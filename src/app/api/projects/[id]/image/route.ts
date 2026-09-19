import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { generateDesign, resolveModel } from "@/lib/design";
import { renderScad } from "@/lib/openscad";
import { referencePath } from "@/lib/storage";
import {
  addGeneration,
  addMessage,
  getGeneration,
  getProject,
  touchProject,
} from "@/lib/queries";
import { describeReferenceImage, type ReferenceReading } from "@/lib/vlm";
import { enrichInBackground, reviewGeneration } from "@/lib/enrich";
import { startTrellisJob } from "@/lib/trellisJob";

export const runtime = "nodejs";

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

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected a multipart form upload." }, { status: 400 });
  }

  const file = form.get("image");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: "An 'image' file is required." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      { error: `Image is larger than the ${Math.round(MAX_BYTES / 1024 / 1024)}MB limit.` },
      { status: 413 }
    );
  }

  const rawMode = form.get("mode");
  const mode: Mode = isMode(rawMode) ? rawMode : "auto";
  const instruction = typeof form.get("message") === "string" ? String(form.get("message")).trim() : "";

  const referenceId = randomUUID();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const refFile = referencePath(referenceId);
  fs.writeFileSync(refFile, bytes);

  // Read the image first in every mode: the brief seeds the OpenSCAD path, and on
  // the TRELLIS path it is what the chat thread shows for an otherwise opaque job.
  let reading: ReferenceReading | null = null;
  try {
    reading = (await describeReferenceImage(refFile)).value;
  } catch (err) {
    if (mode === "openscad") {
      return NextResponse.json(
        { error: `No vision endpoint could read the image: ${(err as Error).message}` },
        { status: 502 }
      );
    }
    // On the TRELLIS path the brief is a nicety; the reconstruction needs the
    // pixels, not our description of them.
  }

  const userLabel = instruction || "Build this part from the attached reference image.";
  addMessage(id, "user", reading ? `${userLabel}\n\n[image read as]\n${briefText(reading)}` : userLabel);

  const useTrellis =
    mode === "trellis" || (mode === "auto" && reading !== null && !reading.printable_as_openscad);

  if (useTrellis) {
    const job = await startTrellisJob(id, bytes, file.name || "reference.png", {
      referenceBrief: reading ? briefText(reading) : null,
      prompt: userLabel,
      referenceSource: "upload",
    });
    touchProject(id);
    if (job.status === "error") {
      return NextResponse.json({ error: job.error, job, brief: reading }, { status: 502 });
    }
    return NextResponse.json({ path: "trellis", job, brief: reading }, { status: 202 });
  }

  // Parametric path: hand the brief to the text model and compile as usual.
  const { model, fellBackFrom } = resolveModel(project.model);
  let result;
  try {
    result = await generateDesign(model, [], userLabel, {
      referenceBrief: reading ? briefText(reading) : null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to reach the design model.";
    return NextResponse.json({ error: message }, { status: 502 });
  }

  const assistantMessage = addMessage(id, "assistant", result.assistantText);

  let generation = null;
  let review = null;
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
      "uploaded-image"
    );
    if (rendered.stlOk && rendered.thumbnailOk) {
      await reviewGeneration(generationId, userLabel);
      generation = getGeneration(generationId) ?? generation;
      review = generation.review_json ? JSON.parse(generation.review_json) : null;
      enrichInBackground(generationId);
    }
  }

  touchProject(id);

  return NextResponse.json({
    path: "openscad",
    assistantMessage,
    generation,
    review,
    brief: reading,
    modelUsed: model,
    modelFellBackFrom: fellBackFrom,
  });
}
