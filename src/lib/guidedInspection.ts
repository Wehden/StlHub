export const INSPECTION_CHECKS = [
  "I inspected the shape",
  "I checked how it sits on the bed",
  "I checked size, layers and supports in my slicer",
] as const;
export type InspectionChecks = [boolean, boolean, boolean];
export function inspectionKey(identity: string, project: string, generation: string, schema: 1 | 2 = 2): string {
  return JSON.stringify(["stlhub-inspection", schema, identity, project, generation]);
}
export function parseInspectionChecks(raw: string | null): InspectionChecks {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (Array.isArray(value) && value.length === 3 && value.every(v => typeof v === "boolean"))
      return value as InspectionChecks;
  } catch { /* Invalid session data starts with fresh checks. */ }
  return [false, false, false];
}
export function previewSaveBlocked(parent: string, selected: string | null, created: number, now: number): string | null {
  if (parent !== selected) return "Return to the source version before saving this preview.";
  if (now - created > 30 * 60_000) return "This preview expired. Discard it and request a fresh preview.";
  return null;
}
