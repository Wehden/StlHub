import { completionDiagnostics, requestContextStats, type CompletionDiagnostics } from "./completion";
import { buildUserPayload, type DesignContext } from "./designPrompt";
import type { MessageRow } from "./db";
import { providerFailure } from "./providerErrors";
/**
 * Text → reference image, via an OpenRouter image-output model.
 *
 * This feeds the TRELLIS path: TRELLIS reconstructs 3D geometry from a single
 * view, so for a request that scripted CAD cannot express we generate a clean
 * reference image first and reconstruct from that.
 *
 * The prompt wrapper matters more than the model choice. TRELLIS wants one
 * isolated object, fully in frame, on a plain background, with no props, text or
 * hard shadows — anything else gets reconstructed as if it were part of the
 * object. `buildImagePrompt` enforces that shape.
 */

const BASE_URL = (process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1").replace(
  /\/+$/,
  ""
);
// Any OpenRouter slug whose output modalities include "image". Verified present
// 2026-09-17: google/gemini-3-pro-image, google/gemini-2.5-flash-image (cheapest),
// google/gemini-3.1-flash-image, openai/gpt-5-image.
const MODEL = process.env.IMAGEGEN_MODEL ?? "google/gemini-3-pro-image";
const API_KEY = process.env.STL_HUB_KEY ?? process.env.OPENROUTER_API_KEY;
const TIMEOUT_MS = Number(process.env.IMAGEGEN_TIMEOUT_MS ?? 180_000);
const TITLE = process.env.OPENROUTER_TITLE ?? "STL.Hub";
const REFERER = process.env.OPENROUTER_REFERER;

export function isImageGenConfigured(): boolean {
  return Boolean(API_KEY);
}

export function imageGenConfig() {
  return { baseUrl: BASE_URL, model: MODEL, configured: isImageGenConfigured() };
}

export function buildImagePrompt(request: string): string {
  return `A single 3D-printable object: ${request}

Render it as a clean product photograph for 3D reconstruction:
- exactly one object, centred and entirely within frame
- plain flat neutral-grey background, no scene, no surface, no props
- even diffuse lighting, no hard shadows, no reflections
- three-quarter view so height, width and depth are all readable
- the whole object sharply in focus
- no text, no labels, no dimensions, no people, no hands, no packaging

Preserve the requested subject’s anatomy, silhouette, and fine surface detail. Show a solid three-dimensional object, not a flat illustration.`;
}

/**
 * Pull image bytes out of an OpenRouter chat completion.
 *
 * Shape-tolerant on purpose: providers return generated images either as
 * `message.images[]` or as image parts inside `message.content[]`, and the URL is
 * either a data: URI or an https: link that has to be fetched.
 */
async function extractImage(data: unknown): Promise<Buffer> {
  const urls: string[] = [];

  const body = data as {
    model?: string;
    choices?: {
      finish_reason?: string;
      message?: {
        images?: { image_url?: { url?: string }; url?: string; b64_json?: string }[];
        content?: unknown;
        refusal?: string;
      };
    }[];
    // The dedicated image endpoint's shape, in case a provider answers that way.
    data?: { b64_json?: string; url?: string }[];
  } | null;

  const choice = body?.choices?.[0];
  const msg = choice?.message;

  for (const entry of msg?.images ?? []) {
    const url = entry?.image_url?.url ?? entry?.url;
    if (typeof url === "string") urls.push(url);
    if (typeof entry?.b64_json === "string") {
      return Buffer.from(entry.b64_json, "base64");
    }
  }

  if (Array.isArray(msg?.content)) {
    for (const part of msg.content as { type?: string; image_url?: { url?: string } }[]) {
      const url = part?.image_url?.url;
      if (typeof url === "string") urls.push(url);
    }
  }

  for (const entry of body?.data ?? []) {
    if (typeof entry?.b64_json === "string") {
      return Buffer.from(entry.b64_json, "base64");
    }
    if (typeof entry?.url === "string") urls.push(entry.url);
  }

  if (urls.length === 0) {
    // Report what DID come back. Blaming the model slug is usually wrong: far more
    // often the model answered in text (a refusal, or a description of the image
    // it declined to draw), and without the shape there is nothing to act on.
    const shape = [
      `model=${body?.model ?? "?"}`,
      `finish_reason=${choice?.finish_reason ?? "?"}`,
      `images=${Array.isArray(msg?.images) ? msg.images.length : "absent"}`,
      `content=${
        typeof msg?.content === "string"
          ? `text(${msg.content.length})`
          : Array.isArray(msg?.content)
            ? `parts(${msg.content.length})`
            : "absent"
      }`,
    ].join(" ");
    const said =
      typeof msg?.refusal === "string" && msg.refusal
        ? msg.refusal
        : typeof msg?.content === "string"
          ? msg.content.slice(0, 300)
          : "";
    throw new Error(
      `The image model returned no image [${shape}]${said ? `. It said: ${said}` : ""}`
    );
  }

  const url = urls[0];

  // [\s\S] rather than the /s flag, which needs an es2018 target.
  const dataUri = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]*)$/);
  if (dataUri) {
    return Buffer.from(dataUri[2], "base64");
  }

  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) {
    throw new Error(`Could not download the generated image (HTTP ${res.status}).`);
  }
  return Buffer.from(await res.arrayBuffer());
}

export type GeneratedImage = {
  diagnostics?: CompletionDiagnostics;
  bytes: Buffer;
  model: string;
  /** Any prose the model returned alongside the image. */
  note: string | null;
};

export async function generateReferenceImage(
  request: string,
  modelOverride?: string | null,
  context: DesignContext = {},
  history: MessageRow[] = []
): Promise<GeneratedImage> {
  const model = modelOverride?.trim() || MODEL;
  if (!API_KEY) {
    throw new Error(
      "No OpenRouter key is set (STL_HUB_KEY or OPENROUTER_API_KEY), so reference images cannot be generated."
    );
  }

  const messages = [
    { role: "system", content: "Create a reference image for the primary image-to-3D pipeline. Preserve the user’s requirements across the conversation. Earlier assistant designs are unapproved proposals, not new user requirements. Do not silently substitute a decorative prop for a requested function; disclose any limitation in accompanying text. A rendered image cannot establish mechanical function." },
    ...history.map(m => ({ role: m.role, content: m.content })),
    { role: "user", content: buildUserPayload(buildImagePrompt(request), context) },
  ];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`,
        ...(REFERER ? { "HTTP-Referer": REFERER } : {}),
        "X-Title": TITLE,
      },
      body: JSON.stringify({
        model,
        messages,
        // Required for image output; text stays allowed so a refusal or caption
        // still comes back as readable prose rather than an empty response.
        modalities: ["image", "text"],
      }),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("The image generation request timed out.");
    }
    throw new Error(`Failed to reach OpenRouter for image generation: ${(err as Error).message}`);
  }

  try {
    if (!res.ok) throw providerFailure(res.status, await res.json().catch(() => null));

    const data = await res.json();
    if (data?.error) {
      throw providerFailure(res.status, data);
    }

    const message = data?.choices?.[0]?.message;
    const bytes = await extractImage(data);
    if (bytes.length === 0) {
      throw new Error("The image model returned an empty image.");
    }

    const note = typeof message?.content === "string" && message.content.trim()
      ? message.content.trim()
      : null;

    const diagnostics = { ...completionDiagnostics(data, "OpenRouter image"), ...requestContextStats(messages) };
    return { bytes, model, note, diagnostics };
  } finally { clearTimeout(timer); }
}
