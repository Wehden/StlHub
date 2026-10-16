import { trackAcceptedWork } from "./releaseControl";
import fs from "node:fs";
import { thumbnailPath } from "./storage";
import { setGenerationCaption, setGenerationPrintability, setGenerationReview } from "./queries";
import { captionModel, critiquePrintability, describeRender } from "./vlm";
import { judgeAgainstRequest } from "./llm";

/**
 * VLM enrichment of a finished generation.
 *
 * Every function here is best-effort and swallows its own failure: a gallery
 * caption or a printability note is worth having, but never worth turning a
 * successful render into a failed request. Failures are logged and the generation
 * simply keeps its null columns, which the UI reads as "not looked at".
 */

function log(stage: string, err: unknown) {
  console.warn(`[vlm] ${stage} failed: ${err instanceof Error ? err.message : String(err)}`);
}

/**
 * Visual QA. Returns feedback to replay into the next design turn when the render
 * does not match, or null when it matches / could not be judged.
 */
export async function reviewGeneration(
  generationId: string,
  userRequest: string
): Promise<string | null> {
  const thumb = thumbnailPath(generationId);
  if (!fs.existsSync(thumb)) return null;

  try {
    // Two stages, deliberately split: the VLM describes the render without ever
    // seeing the request, then an image-blind text model judges the description
    // against it. See describeRender() for the false pass this prevents.
    const { value: seen, endpoint } = await describeRender(thumb);
    const verdict = await judgeAgainstRequest(userRequest, seen);

    // Store what was seen alongside the verdict: when a verdict looks wrong, the
    // description is the only way to tell a blind VLM from a bad judge.
    const record = { ...verdict, seen };
    setGenerationReview(generationId, verdict.matches, JSON.stringify(record), endpoint);
    if (verdict.matches) return null;

    const problems = verdict.problems.length
      ? verdict.problems.map((p) => `- ${p}`).join("\n")
      : "- (no specific defect named)";
    return `A vision model described the render as: ${seen.description}\n\nProblems:\n${problems}`;
  } catch (err) {
    log("render review", err);
    return null;
  }
}

export async function captionGeneration(generationId: string): Promise<void> {
  const thumb = thumbnailPath(generationId);
  if (!fs.existsSync(thumb)) return;
  try {
    const { value } = await captionModel(thumb);
    setGenerationCaption(generationId, value.caption, value.tags);
  } catch (err) {
    log("caption", err);
  }
}

export async function critiqueGeneration(generationId: string): Promise<void> {
  const thumb = thumbnailPath(generationId);
  if (!fs.existsSync(thumb)) return;
  try {
    const { value } = await critiquePrintability(thumb);
    setGenerationPrintability(generationId, JSON.stringify(value));
  } catch (err) {
    log("printability critique", err);
  }
}

/**
 * How long a response will wait for visual QA before going out without it.
 *
 * On a warm GPU endpoint the two stages take a few seconds. When vision is cold
 * or down, callVlm walks three endpoints at up to 120s each — six minutes of
 * "Working…" on a build that had already succeeded and been saved.
 */
const REVIEW_BUDGET_MS = Number(process.env.REVIEW_BUDGET_MS ?? 20_000);

/**
 * Visual QA within a budget, then caption and critique behind it.
 *
 * The response waits for the verdict only as long as REVIEW_BUDGET_MS. Past that
 * the review is NOT abandoned: it keeps running, stores its verdict when it
 * lands, and the page picks it up on its next refresh. `pending` tells the
 * caller which of the two happened.
 *
 * Caption and critique are chained behind the review rather than started beside
 * it, whichever way the race went: the vision endpoints are a small shared pool
 * and three concurrent reads of one thumbnail only make each of them slower.
 */
export async function reviewWithinBudget(
  generationId: string,
  userRequest: string,
  budgetMs: number = REVIEW_BUDGET_MS
): Promise<{ pending: boolean }> {
  // reviewGeneration never rejects — it logs and returns null.
  const work = trackAcceptedWork(() => reviewGeneration(generationId, userRequest));
  void work.then(() => enrichInBackground(generationId));

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), budgetMs);
  });
  try {
    const winner = await Promise.race([work.then(() => "done" as const), timeout]);
    return { pending: winner === "timeout" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Caption and critique together, off the request path.
 *
 * Both read the same thumbnail and neither feeds back into generation, so they
 * run after the response has gone out. Sequential on purpose: the vision
 * endpoints are a small shared pool and the GPU one holds a single 15GB model.
 */
export function enrichInBackground(generationId: string): void {
  void trackAcceptedWork(async () => {
    await captionGeneration(generationId);
    await critiqueGeneration(generationId);
  });
}
