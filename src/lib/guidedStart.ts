export const GUIDED_DRAFT_KEY = "stlhub-guided-draft-v1";
export type GuidedMethod = "auto" | "parametric" | "uploaded-image";
export type GuidedDraft = { method: GuidedMethod; prompt: string };
export function parseGuidedDraft(raw: string | null): GuidedDraft | null {
  if (!raw) return null;
  try {
    const draft = JSON.parse(raw);
    if (!draft || !["auto", "parametric", "uploaded-image"].includes(draft.method) || typeof draft.prompt !== "string" || draft.prompt.length > 8000) return null;
    return { method: draft.method, prompt: draft.prompt };
  } catch { return null; }
}
