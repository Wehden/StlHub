import { isModelChoice } from "./modelChoices";
import { generationContext } from "./generationContext";
import { requestIdentity, authenticationRequired, privateJson } from "@/lib/identity";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { runDesign } from "@/lib/design";
import { renderScad } from "@/lib/openscad";
import { referencePath } from "@/lib/storage";
import {
  addGeneration,
  addMessage,
  getGeneration,
  getOwnedProject,
  setProjectBrief,
  touchProject,
} from "@/lib/queries";
import { describeReferenceImage, type ReferenceReading } from "@/lib/vlm";
import { reviewWithinBudget } from "@/lib/enrich";
import { imageBrief } from "@/lib/brief";
import { startTrellisJob } from "@/lib/trellisJob";



const MAX_BYTES = Number(process.env.MAX_UPLOAD_BYTES ?? 16 * 1024 * 1024);

type Mode = "auto" | "openscad" | "trellis";

function isMode(value: unknown): value is Mode {
  return value === "auto" || value === "openscad" || value === "trellis";
}

/** The VLM's reading, as a brief the text model can build from. */
function briefText(reading: ReferenceReading): string {
  return [
    reading.description,
    `Primary shapes: ${reading.primary_shapes.join(", ") || "not identified"}`,
    `Features: ${reading.features.join(", ") || "none identified"}`,
    `Proportions: ${reading.approximate_proportions}`,
  ].join("\n");
}

export async function executeImage(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const project = getOwnedProject(id, identity);
  if (!project) {
    return privateJson({ error: "Project not found" }, { status: 404 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return privateJson({ error: "Expected a multipart form upload." }, { status: 400 });
  }

  const file = form.get("image");
  if (!(file instanceof File) || file.size === 0) {
    return privateJson({ error: "An 'image' file is required." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return privateJson(
      { error: `Image is larger than the ${Math.round(MAX_BYTES / 1024 / 1024)}MB limit.` },
      { status: 413 }
    );
  }

  if (form.get("mode") === "openscad") return privateJson({ error: "Parametric generation is temporarily disabled. Choose Generated image → 3D or Your image → 3D." }, { status: 400 });
  const previous = generationContext(id);
  const rawMode = form.get("mode");
  const mode: Mode = isMode(rawMode) ? rawMode : "auto";
  const instruction = typeof form.get("message") === "string" ? String(form.get("message")).trim() : "";

  const bytes = new Uint8Array(await file.arrayBuffer());

  // Read the image first in every mode: the brief seeds the OpenSCAD path, and on
  // the TRELLIS path it is what the chat thread shows for an otherwise opaque job.
  //
  // The vision client reads from a path, so the upload touches disk — but only
  // for the length of the read. Nothing records this id: a TRELLIS job keeps its
  // own copy under the job id and a parametric build keeps none, so a file left
  // here is up to 16MB that project deletion can never find.
  const scratchFile = referencePath(`upload-${randomUUID()}`);
  let reading: ReferenceReading | null = null;
  let readError: string | null = null;
  try {
    fs.writeFileSync(scratchFile, bytes);
    reading = (await describeReferenceImage(scratchFile)).value;
  } catch (err) {
    readError = (err as Error).message;
  } finally {
    fs.rmSync(scratchFile, { force: true });
  }

  // With vision down the text model would be handed "build the attached image"
  // and no image — it cannot see pixels, so it would invent an unrelated part.
  // TRELLIS needs only the pixels, so `auto` goes there; an explicit `openscad`
  // has no honest way to proceed.
  if (!reading && mode === "openscad") {
    return privateJson(
      { error: `No vision endpoint could read the image: ${readError ?? "unknown error"}` },
      { status: 502 }
    );
  }
  const useTrellis = mode !== "openscad";

  const readingText = reading ? briefText(reading) : null;
  const userLabel = instruction || "Build this part from the attached reference image.";
  addMessage(id, "user", readingText ? `${userLabel}\n\n[image read as]\n${readingText}` : userLabel);

  // What this build is an attempt AT: the typed instruction plus what was read
  // off the picture. The placeholder label above is not intent — judging a render
  // against "build this part from the attached image" tells the judge nothing.
  const intent = imageBrief(instruction, readingText);

  // An instruction revises the group's brief, as it does in ../generate; without
  // one, an upload into a group that already has a brief is another attempt at
  // that brief and leaves it alone.
  if (intent && (instruction || !project.brief) && intent !== project.brief) {
    setProjectBrief(id, intent);
  }
  const reviewIntent = intent ?? project.brief;

  if (useTrellis) {
    const job = await startTrellisJob(id, bytes, file.name || "reference.png", {
      referenceBrief: readingText,
      // Null rather than the placeholder: the watcher reviews the finished mesh
      // against this, and skips the review when there is no real intent.
      prompt: reviewIntent,
      referenceSource: "upload",
    });
    if (!job) return privateJson({ error: "Project not found." }, { status: 404 });
    touchProject(id);
    if (job.status === "error") {
      return privateJson({ error: job.error, job, brief: reading }, { status: 502 });
    }
    return privateJson(
      { path: "trellis", job, brief: reading, visionUnavailable: !reading },
      { status: 202 }
    );
  }

  // Parametric path: hand the image itself to a model that can see it, and the
  // VLM's written brief to one that cannot.
  //
  // This is the whole point on a technical drawing. Measured 2026-09-19: a
  // multi-view sheet read as "a stand for a tablet ... includes a charging coil"
  // with every dimension dropped, and Claude Sonnet 5 — which reads drawings
  // fine — was handed only that paragraph and invented the part. The visual
  // check caught it, but the pixels should never have been thrown away.
  let result;
  try {
    result = await runDesign(id, isModelChoice(form.get("model")) ? form.get("model") as typeof project.model : project.model, previous.history, userLabel, {
      ...previous.context,
      referenceBrief: readingText,
      referenceImage: { base64: Buffer.from(bytes).toString("base64"), mediaType: file.type || "image/png" },
    });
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
    const rendered = await renderScad(generationId, result.scadCode);
    generation = addGeneration(
      id,
      result.scadCode,
      rendered.stlOk,
      rendered.thumbnailOk,
      rendered.error,
      generationId,
      "openscad",
      "uploaded-image",
      result.attribution
    );
    if (rendered.stlOk && rendered.thumbnailOk && reviewIntent) {
      ({ pending: reviewPending } = await reviewWithinBudget(generationId, reviewIntent));
      generation = getGeneration(generationId) ?? generation;
      review = generation.review_json ? JSON.parse(generation.review_json) : null;
    }
  }

  touchProject(id);

  return privateJson({
    path: "openscad",
    assistantMessage,
    generation,
    review,
    reviewPending,
    brief: reading,
    modelUsed: result.attribution.responseModelId ?? result.attribution.modelId,
    modelAttribution: result.attribution,
    modelSawImage: result.modelSawImage,
    modelFellBackFrom: null,
  });
}
