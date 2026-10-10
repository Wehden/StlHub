import { requestIdentity, authenticationRequired, privateJson } from "@/lib/identity";
import { randomUUID } from "node:crypto";
import { runDesign } from "@/lib/design";
import { renderScad } from "@/lib/openscad";
import {
  addGeneration,
  addMessage,
  getGeneration,
  getOwnedProject,
  setProjectBrief,
  setProjectModel,
  touchProject,
} from "@/lib/queries";
import { isModelChoice } from "@/lib/modelChoices";
import { generateReferenceImage, isImageGenConfigured } from "@/lib/imagegen";
import { classifyBriefShape } from "@/lib/llm";
import { reviewWithinBudget } from "@/lib/enrich";
import { startTrellisJob } from "@/lib/trellisJob";
import type { BuildMethod } from "@/lib/types";

export const runtime = "nodejs";

function isMethod(v: unknown): v is BuildMethod {
  return v === "parametric" || v === "generated-image" || v === "uploaded-image";
}

/**
 * Build a new version of a model group, by any method that does not need a file.
 *
 * This is what "try another method" calls. The project's `brief` is the single
 * instruction set every version in the group is an attempt at, so re-running it
 * through a different method produces a comparable alternative rather than an
 * unrelated model. Pass `message` only to revise the brief.
 *
 * `uploaded-image` is not handled here — it needs multipart, and lives at
 * ../image.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const project = getOwnedProject(id, identity);
  if (!project) {
    return privateJson({ error: "Project not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => ({}));
  if (body?.model !== undefined && !isModelChoice(body.model)) {
    return privateJson({ error: "model is not a known choice" }, { status: 400 });
  }
  const method: BuildMethod = isMethod(body?.method) ? body.method : "parametric";

  if (method === "uploaded-image") {
    return privateJson(
      { error: "Attach an image to use that method." },
      { status: 400 }
    );
  }

  // A fresh instruction revises the brief; otherwise reuse what the group is for.
  const incoming = typeof body?.message === "string" ? body.message.trim() : "";
  const prompt = incoming || project.brief || "";
  if (!prompt) {
    return privateJson(
      { error: "This model has no brief yet — describe what you want first." },
      { status: 400 }
    );
  }
  if (incoming && incoming !== project.brief) setProjectBrief(id, incoming);
  else if (!project.brief) setProjectBrief(id, prompt);

  // The model choice is per-attempt and sticks to the group, so the selector on
  // the project page changes what the NEXT version uses.
  if (isModelChoice(body?.model) && body.model !== project.model) {
    setProjectModel(id, body.model);
  }
  const chosen = isModelChoice(body?.model) ? body.model : project.model;

  // ── Reconstruct from a generated reference image ───────────────────────────
  if (method === "generated-image") {
    if (!isImageGenConfigured()) {
      return privateJson(
        { error: "Reference-image generation needs an OpenRouter key (STL_HUB_KEY)." },
        { status: 503 }
      );
    }

    // Route check before spending GPU minutes.
    //
    // Advisory, never blocking: the method was an explicit choice and `force`
    // honours it. But reconstruction of a hard-edged mechanical part does not
    // converge — measured 2026-09-18, a cable guide returned 186 comparable
    // fragments, largest holding 11% of the volume, unrepairable by any rung and
    // from a perfectly good reference image. Better to spend two seconds saying
    // so than four minutes proving it again.
    if (!body?.force) {
      try {
        const shape = await classifyBriefShape(prompt);
        if (shape.verdict === "parametric") {
          return privateJson(
            {
              recommendation: {
                suggested: "parametric",
                requested: method,
                reason: shape.reason,
                detail:
                  "Reconstruction tends not to converge on hard-edged mechanical parts — " +
                  "it comes back as many disconnected fragments that no repair step can " +
                  "reassemble. The parametric method gives a watertight result by " +
                  "construction, with real dimensions and an editable script.",
              },
            },
            { status: 409 }
          );
        }
      } catch (err) {
        // A classifier outage must not block a build the user asked for.
        console.warn(`[route] brief classification failed: ${String(err)}`);
      }
    }

    addMessage(id, "user", `[Generated image → TRELLIS] ${prompt}`);

    let generated;
    try {
      generated = await generateReferenceImage(
        prompt,
        typeof body?.imageModel === "string" ? body.imageModel : null
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not generate a reference image.";
      addMessage(id, "assistant", `I couldn't generate a reference image: ${message}`);
      touchProject(id);
      return privateJson({ error: message }, { status: 502 });
    }

    addMessage(
      id,
      "assistant",
      `Drew a reference with \`${generated.model}\` and sent it to TRELLIS. This runs on a single shared GPU, so it takes a few minutes.`
    );

    const job = await startTrellisJob(id, generated.bytes, "generated-reference.png", {
      prompt,
      referenceSource: "generated",
      referenceModel: generated.model,
    });
    touchProject(id);

    if (job.status === "error") {
      return privateJson({ error: job.error, job }, { status: 502 });
    }
    return privateJson({ method, job }, { status: 202 });
  }

  // ── Parametric ─────────────────────────────────────────────────────────────
  addMessage(id, "user", `[Parametric] ${prompt}`);

  let result;
  try {
    // No history: this is a fresh attempt at the brief, not a refinement of the
    // last one. Refinements go through ../chat, which does carry the thread.
    result = await runDesign(id, chosen, [], prompt, {});
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to reach the design model.";
    return privateJson({ error: message }, { status: 502 });
  }

  const assistantMessage = addMessage(id, "assistant", result.assistantText, result.attribution);

  let generation = null;
  let review = null;
  let reviewPending = false;
  if (result.scadCode) {
    const generationId = randomUUID();
    const rendered = renderScad(generationId, result.scadCode);
    generation = addGeneration(
      id,
      result.scadCode,
      rendered.stlOk,
      rendered.thumbnailOk,
      rendered.error,
      generationId,
      "openscad",
      "parametric",
      result.attribution
    );
    if (rendered.stlOk && rendered.thumbnailOk) {
      ({ pending: reviewPending } = await reviewWithinBudget(generationId, prompt));
      generation = getGeneration(generationId) ?? generation;
      review = generation.review_json ? JSON.parse(generation.review_json) : null;
    }
  }

  touchProject(id);

  return privateJson({
    method,
    assistantMessage,
    generation,
    review,
    reviewPending,
    modelUsed: result.attribution.responseModelId ?? result.attribution.modelId,
    modelAttribution: result.attribution,
    modelFellBackFrom: null,
  });
}
