import type { BuildTask } from "./buildTasks";
import { isModelChoice, type ModelChoice } from "./modelChoices";

export type ImageOrder = { message: string; model: ModelChoice; draftTaskId?: string };
export type ImageIntent = { id: string; previous: string; model: ModelChoice; fingerprint: string };

const pending = new Map<string, ImageIntent>();
const storageKey = (id: string) => `stlhub-pending-images:${id}`;
const body = (order: ImageOrder) => JSON.stringify({
  method: "generated-image", message: order.message, model: order.model, draftTaskId: order.draftTaskId,
});

// The receipt survives in this tab. Do not persist descriptions in the browser.
export function pendingImages(project: string) {
  const cached = pending.get(project);
  if (cached) return cached;
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey(project)) ?? "null");
    if (saved && isModelChoice(saved.model) && typeof saved.id === "string" && typeof saved.previous === "string" && typeof saved.fingerprint === "string")
      return saved as ImageIntent;
  } catch { /* Storage restrictions leave the in-memory guard in place. */ }
  return null;
}

export function clearImages(project: string, intent: ImageIntent) {
  if (pendingImages(project)?.id !== intent.id) return;
  pending.delete(project);
  try { sessionStorage.removeItem(storageKey(project)); } catch { /* Storage unavailable. */ }
}

async function fingerprint(order: ImageOrder) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body(order)));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,"0")).join("");
}

export function isImageReceipt(task: BuildTask | undefined, project: string): task is BuildTask {
  return !!task && typeof task.id === "string" && !!task.id && task.project_id === project &&
    task.kind === "generate" && ["queued", "running", "done", "error"].includes(task.status);
}

export async function submitImages(project: string, order: ImageOrder, previous: string, retry?: ImageIntent) {
  const proof = await fingerprint(order);
  const existing = pendingImages(project);
  if (existing && !retry) return { pending: existing };
  if (retry && (existing?.id !== retry.id || proof !== retry.fingerprint || previous !== retry.previous))
    throw new Error("The project changed. Check the saved request before starting a new one.");
  const intent = retry ?? { id: crypto.randomUUID(), previous, model: order.model, fingerprint: proof };
  pending.set(project, intent);
  try { sessionStorage.setItem(storageKey(project), JSON.stringify(intent)); } catch { /* Use memory only. */ }
  try {
    const res = await fetch(`/api/projects/${project}/generate`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(60_000),
      headers: { "Content-Type": "application/json", "Idempotency-Key": intent.id, "X-STL-Previous-Task": intent.previous },
      body: body(order),
    });
    const data = await res.json().catch(() => null);
    if (res.status === 202 && isImageReceipt(data?.task, project)) {
      // Terminal replays need a fresh view of the results. Advancing the
      // last task alone would enable another purchase on stale images.
      if (["done","error"].includes(data.task.status)) return { pending: intent };
      clearImages(project, intent);
      return { task: data.task as BuildTask };
    }
    if ((!retry || data?.superseded === true) && [400,404,409,413,422].includes(res.status) && typeof data?.error === "string") {
      clearImages(project, intent);
      return { rejected: data.error as string };
    }
  } catch { /* A gateway failure can follow a successful enqueue. */ }
  return { pending: intent };
}

export async function sameOrder(intent: ImageIntent, order: ImageOrder) {
  return intent.fingerprint === await fingerprint(order);
}
