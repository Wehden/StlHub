import fs from "node:fs";
import { getMessages, getLatestGeneration, getProject, listJobs } from "./queries";
import { referencePath } from "./storage";
import type { DesignContext } from "./designPrompt";

/** Caller must authenticate ownership before assembling this private context. */
export function generationContext(projectId: string) {
  const project = getProject(projectId);
  const previous = getLatestGeneration(projectId);
  const context: DesignContext = {
    projectBrief: project?.brief,
    previousScad: previous?.scad_code || null,
    previousError: previous?.error,
    previousReview: previous?.review_matches === 0 ? previous.review_json : null,
  };
  const reference = listJobs(projectId).filter(job => job.reference_source === "upload")
    .sort((a, b) => b.created_at - a.created_at).find(job => fs.existsSync(referencePath(job.id)));
  if (reference) {
    const bytes = fs.readFileSync(referencePath(reference.id));
    context.referenceBrief = reference.reference_brief;
    // Preserve the actual uploaded image, not only a VLM paraphrase.
    const mediaType = bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg"
      : bytes.subarray(0, 4).toString() === "RIFF" ? "image/webp" : "image/png";
    context.referenceImage = { base64: bytes.toString("base64"), mediaType };
  }
  return { history: getMessages(projectId), context };
}
