import type { OperationReport } from "./meshOperations";

// Historical versions remain readable. A pending preview can outlive the mesh
// service that produced it, so check it again at save time, including chat edits.
export function contactRefusal(report: OperationReport): string | null {
  if (!["repair", "thicken", "solidify", "cavities"].includes(report.operation)) return null;
  const count = report.quality?.singular_vertices;
  if (typeof count === "number" && count > 0)
    return "Surfaces still touch at a point. This version is unchanged.";
  if (count !== 0) return "Preview again to check for point contacts.";
  if (report.can_save !== true || report.watertight !== true)
    return "This edit didn’t produce a closed surface. This version is unchanged.";
  return null;
}
