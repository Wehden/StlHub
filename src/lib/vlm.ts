import fs from "node:fs";

/**
 * Vision-language calls against the laminarflow cluster.
 *
 * These deliberately do NOT go through the qwen pool. The pool round-robins over
 * four Ollama members and one of them (backdraft's RX 6600, ROCm,
 * OLLAMA_MAX_LOADED_MODELS=1) carries only qwen2.5:7b — measured 2026-09-17, one
 * request in eight came back `404 model 'qwen2.5vl:7b' not found`. Vision uses the
 * cluster's dedicated endpoint list instead: GPU first, then the two CPU
 * fallbacks that exist precisely so vision keeps serving when the GPU dies.
 *
 * See docs/cluster-integration.md.
 */

const DEFAULT_ENDPOINTS = [
  "http://eisbox.localdomain:11434", // 32GB V100, qwen2.5vl:7b resident
  "http://eisbox.localdomain:11435", // CPU fallback
  "http://laminarflow.localdomain:11436", // CPU fallback
];

function endpoints(): string[] {
  const raw = process.env.VLM_ENDPOINTS;
  if (!raw) return DEFAULT_ENDPOINTS;
  const list = raw
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return list.length > 0 ? list : DEFAULT_ENDPOINTS;
}

const MODEL = process.env.VLM_MODEL ?? "qwen2.5vl:7b";
// The GPU endpoint answers a short prompt in well under a second warm, but the
// CPU fallbacks are minutes-slow on a cold model file. Bounded per endpoint so a
// hung GPU still leaves time to fail over.
const TIMEOUT_MS = Number(process.env.VLM_TIMEOUT_MS ?? 120_000);
// Matches the cluster prober: keeps the model resident between calls.
const KEEP_ALIVE = process.env.VLM_KEEP_ALIVE ?? "10m";

export type VlmAttempt = { endpoint: string; error: string };

export class VlmUnavailableError extends Error {
  readonly attempts: VlmAttempt[];
  constructor(attempts: VlmAttempt[]) {
    super(
      `No VLM endpoint answered. Tried: ${attempts
        .map((a) => `${a.endpoint} (${a.error})`)
        .join("; ")}`
    );
    this.name = "VlmUnavailableError";
    this.attempts = attempts;
  }
}

type VlmResult<T> = { value: T; endpoint: string };

/**
 * POST /api/chat to each endpoint in order until one answers.
 *
 * `schema` uses Ollama's structured-output `format` field, so the reply is JSON
 * shaped by the caller rather than prose we have to regex.
 */
async function callVlm<T>(
  prompt: string,
  images: string[],
  schema: Record<string, unknown> | null
): Promise<VlmResult<T>> {
  const attempts: VlmAttempt[] = [];

  for (const endpoint of endpoints()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${endpoint}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODEL,
          stream: false,
          keep_alive: KEEP_ALIVE,
          messages: [{ role: "user", content: prompt, images }],
          ...(schema ? { format: schema } : {}),
          options: { temperature: 0.1 },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const body = await res.text().catch(() => "");
        attempts.push({ endpoint, error: `HTTP ${res.status} ${body.slice(0, 160)}` });
        continue;
      }

      const data = await res.json();
      const content: unknown = data?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        attempts.push({ endpoint, error: "empty response" });
        continue;
      }

      if (!schema) return { value: content.trim() as T, endpoint };

      try {
        return { value: JSON.parse(content) as T, endpoint };
      } catch {
        attempts.push({ endpoint, error: "reply was not valid JSON" });
        continue;
      }
    } catch (err) {
      const message =
        err instanceof Error && err.name === "AbortError"
          ? `timed out after ${TIMEOUT_MS}ms`
          : (err as Error).message;
      attempts.push({ endpoint, error: message });
    } finally {
      clearTimeout(timer);
    }
  }

  throw new VlmUnavailableError(attempts);
}

function imageToBase64(filePath: string): string {
  return fs.readFileSync(filePath).toString("base64");
}

// ── Role 1: visual QA of a render (step 1 — unprimed description) ────────────

export type RenderDescription = {
  description: string;
  shapes: string[];
  openings: string[];
  visible_features: string[];
};

const DESCRIPTION_SCHEMA = {
  type: "object",
  properties: {
    description: { type: "string" },
    shapes: { type: "array", items: { type: "string" } },
    openings: { type: "array", items: { type: "string" } },
    visible_features: { type: "array", items: { type: "string" } },
  },
  required: ["description", "shapes", "openings", "visible_features"],
};

/**
 * Describe a render WITHOUT being told what it was supposed to be.
 *
 * This is deliberately unprimed, and it is the whole point. Measured 2026-09-17:
 * shown a plain cube and told the request was "a 30mm cube with a 10mm hole
 * through the middle", qwen2.5vl:7b answered `matches: true` and volunteered that
 * "the hole is visible and appears to be correctly positioned" — a hole that does
 * not exist in the image. A 7B VLM handed the expected answer will confirm it.
 *
 * So the model is never shown the request. It only reports what is in front of
 * it, and `judgeAgainstRequest` (text-only, never sees the image) decides whether
 * that matches. Confirmation bias has nowhere to enter.
 */
export async function describeRender(
  thumbnailFile: string
): Promise<VlmResult<RenderDescription>> {
  const prompt = `Describe the 3D object in this rendered image. It is a preview of a 3D-printable part.

Report ONLY what is visible. Do not guess at the object's purpose or at features
you cannot see.

- "description": 2-3 sentences describing the visible geometry.
- "shapes": the solid shapes you can make out (e.g. "cube", "cylinder", "flat plate").
- "openings": every hole, bore, slot or cutout you can actually SEE. If the object
  appears solid with no visible opening, return an empty list. Do not list an
  opening you infer but cannot see.
- "visible_features": other visible details — fillets, chamfers, ribs, text,
  protrusions, steps.`;

  return callVlm<RenderDescription>(prompt, [imageToBase64(thumbnailFile)], DESCRIPTION_SCHEMA);
}

export type RenderReview = {
  matches: boolean;
  confidence: "high" | "medium" | "low";
  observations: string;
  problems: string[];
};

// ── Role 2: gallery auto-captioning ──────────────────────────────────────────

export type ModelCaption = { caption: string; tags: string[] };

const CAPTION_SCHEMA = {
  type: "object",
  properties: {
    caption: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["caption", "tags"],
};

/** One short line plus search tags, for the gallery. */
export async function captionModel(thumbnailFile: string): Promise<VlmResult<ModelCaption>> {
  const prompt = `This is a rendered preview of a 3D-printable part.

Write "caption": one short sentence (at most 15 words) describing the object as a
person would name it in a parts gallery. Describe what it is, not that it is a render.

Write "tags": 3 to 6 short lowercase keywords for searching — shape, apparent
function, and notable features. Single words or two-word phrases.`;

  return callVlm<ModelCaption>(prompt, [imageToBase64(thumbnailFile)], CAPTION_SCHEMA);
}

// ── Role 3: image-to-part input ──────────────────────────────────────────────

export type ReferenceReading = {
  description: string;
  primary_shapes: string[];
  features: string[];
  approximate_proportions: string;
  printable_as_openscad: boolean;
};

const REFERENCE_SCHEMA = {
  type: "object",
  properties: {
    description: { type: "string" },
    primary_shapes: { type: "array", items: { type: "string" } },
    features: { type: "array", items: { type: "string" } },
    approximate_proportions: { type: "string" },
    printable_as_openscad: { type: "boolean" },
  },
  required: [
    "description",
    "primary_shapes",
    "features",
    "approximate_proportions",
    "printable_as_openscad",
  ],
};

/**
 * Read a user-supplied photo or sketch into a geometric brief that the text model
 * can turn into OpenSCAD.
 *
 * Set `printable_as_openscad` false for organic or scanned shapes — those belong
 * on the TRELLIS image-to-3D path instead of the parametric one.
 */
export async function describeReferenceImage(
  imageFile: string
): Promise<VlmResult<ReferenceReading>> {
  const prompt = `A user wants to recreate the object in this image as a 3D-printable part.

Describe the actual subject and its visible form. Ignore background, lighting,
hands, and anything that is not the object. Preserve anatomy and surface detail;
do not reinterpret an animal or sculpture as a set of mechanical primitives.

- "description": 2-4 sentences describing what is actually depicted.
- "primary_shapes": visible forms, including anatomical forms for organic subjects.
  Do not force every subject into cylinders, plates, or cones.
- "features": visible details, including eyes, feathers, fur, folds, and fins for
  creatures; holes, slots, or mounting points only when actually present.
- "approximate_proportions": relative proportions, and absolute sizes in mm only
  if something in the image gives real scale. Say "no scale reference" otherwise.
- "printable_as_openscad": true ONLY for clear mechanical or simple geometric
  objects whose visible shape is faithfully defined by primitive geometry.
  False for animals, birds, creatures, characters, sculpture, organic texture,
  or uncertainty. Being possible to approximate with primitives is not enough.
  A mounting base, symmetry, or specified size does not change that.`;

  return callVlm<ReferenceReading>(prompt, [imageToBase64(imageFile)], REFERENCE_SCHEMA);
}

// ── Role 4: printability critique ────────────────────────────────────────────

export type PrintabilityConcern = {
  issue: string;
  severity: "low" | "medium" | "high";
  advice: string;
};

export type PrintabilityCritique = {
  concerns: PrintabilityConcern[];
  recommended_orientation: string;
  supports_needed: boolean;
};

const PRINTABILITY_SCHEMA = {
  type: "object",
  properties: {
    concerns: {
      type: "array",
      items: {
        type: "object",
        properties: {
          issue: { type: "string" },
          severity: { type: "string", enum: ["low", "medium", "high"] },
          advice: { type: "string" },
        },
        required: ["issue", "severity", "advice"],
      },
    },
    recommended_orientation: { type: "string" },
    supports_needed: { type: "boolean" },
  },
  required: ["concerns", "recommended_orientation", "supports_needed"],
};

/** FDM-oriented critique of the visible geometry. */
export async function critiquePrintability(
  thumbnailFile: string
): Promise<VlmResult<PrintabilityCritique>> {
  // The prompt does NOT enumerate defect categories. Measured 2026-09-17: given a
  // checklist ("look for overhangs, bridges, thin walls, sharp corners..."),
  // qwen2.5vl:7b returned the checklist back as five findings — including "thin
  // walls and fragile spikes" — on a plain cube. Every concern must now name the
  // part of the object it was seen on, which a regurgitated category cannot do.
  const prompt = `Review this rendered part for FDM 3D printing (fused filament, no soluble support).

Describe only problems you can SEE in this image. Most simple parts have none —
an empty "concerns" list is the expected answer for a plain, blocky, flat-bottomed
shape, and is better than a guess.

For each concern:
- "issue": the problem AND the specific part of the object it is on (e.g. "the
  underside of the upper arm, which overhangs steeply"). If you cannot point to
  where it is on this object, do not report it.
- "severity": how much it threatens a successful print.
- "advice": one concrete change or print setting.

Then:
- "recommended_orientation": how to place THIS object on the bed, and why.
- "supports_needed": whether the orientation you recommend still needs support.`;

  return callVlm<PrintabilityCritique>(
    prompt,
    [imageToBase64(thumbnailFile)],
    PRINTABILITY_SCHEMA
  );
}

/** Endpoint list and model, for the health route and debugging. */
export function vlmConfig() {
  return { model: MODEL, endpoints: endpoints(), timeoutMs: TIMEOUT_MS };
}
