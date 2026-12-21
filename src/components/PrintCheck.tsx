import type { MeshQuality, MeshReport } from "@/lib/types";
import type { OperationReport } from "@/lib/meshOperations";
import type { ReactNode } from "react";

type Props = {
  report: MeshReport | OperationReport;
  inspect?: ReactNode;
  repair?: ReactNode;
  preview?: boolean;
};

function hasWarning(quality: MeshQuality | undefined, pattern: RegExp) {
  return quality?.warnings?.some(warning => pattern.test(warning)) ?? false;
}

export function printCheck(report: Props["report"]) {
  const q = report.quality;
  const screen = q?.thin_region_screen;
  const thin = (screen?.below_screening_distance ?? 0) > 0 || hasWarning(q, /^Thin-region warning/i);
  const multiple = (q?.surface_components ?? 0) > 1 || hasWarning(q, /^([2-9]|[1-9]\d+) face-connected/);
  const pinched = (q?.singular_vertices ?? 0) > 0;
  const open = (q?.boundary_edges ?? 0) > 0;
  const broken = report.watertight === false || open || Boolean(q?.nonmanifold_edges)
    || hasWarning(q, /winding|non-positive|topology defects/i);
  const rebuilt = "rungs" in report && report.rungs?.some(r => r.name === "voxel remesh" && r.result === "applied");
  const refused = "refused" in report && report.refused;
  const incomplete = !screen || (screen.hits !== undefined && screen.hits < screen.samples);
  const title = open ? "There are gaps in the surface" : broken ? "The surface needs repair"
    : pinched ? "Surfaces touch at a point"
    : thin ? "Walls may disappear in print" : multiple ? "Check how the parts connect"
    : refused ? "Automatic repair stopped" : rebuilt ? "Check for lost detail"
    : incomplete ? "Wall check incomplete"
    : q?.status === "needs_review" || q?.warnings?.length ? "Check this model before printing" : null;
  const action = broken && incomplete ? "Wall thickness is unknown. Look for missing walls in your slicer."
    : pinched ? "These joints may separate in print. Check them in your slicer."
    : thin ? "Look for missing walls in your slicer’s layer preview."
    : broken ? "Check the layers in your slicer."
    : multiple ? "Look for gaps where pieces should join."
    : rebuilt ? "Small openings may have closed."
    : "Check the layers in your slicer.";
  return { title, action, thin, pinched, open, broken, multiple, rebuilt, refused, incomplete };
}

export function PrintCheck({ report, inspect, repair, preview }: Props) {
  const q = report.quality;
  const screen = q?.thin_region_screen;
  const { title, action, thin, pinched, open, broken, multiple, rebuilt, refused, incomplete } = printCheck(report);
  if (!title) return null;
  return <section aria-label="Print check" className="space-y-1 rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-sm">
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium text-amber-200">{preview && open && "input_watertight" in report && report.input_watertight === false
        ? "Gaps remain after this edit" : title}</h3>
      {inspect}
    </div>
    <p className="text-neutral-200">{action}</p>
    {broken && repair}
    {pinched && broken && <p>Some surfaces touch only at a point.</p>}
    {pinched && !broken && incomplete && <p>The wall check is incomplete.</p>}
    {((broken && incomplete) || pinched) && thin && <p>Thin walls may also disappear.</p>}
    {rebuilt && (thin || broken || multiple || refused) && <p>Rebuilding may have closed small openings.</p>}
    <details className="text-xs text-neutral-300">
      <summary className="cursor-pointer py-1 text-neutral-300">Show checks</summary>
      <ul className="list-disc space-y-1 pl-4">
        {pinched && <li>Point contacts · {q?.singular_vertices}</li>}
        {screen && <li>{screen.below_screening_distance} of {screen.samples} samples found another surface within {screen.screening_distance_mm} mm. This can be a thin wall or a nearby surface.</li>}
        {incomplete && <li>{screen ? `Only ${screen.hits} samples returned a distance.` : "No wall measurements are available for this version."}</li>}
        {multiple && <li>{q?.surface_components ?? "Several"} separate surfaces. These can be parts, hollow spaces or overlaps.</li>}
        {broken && <li>{q?.boundary_edges ?? "Unknown"} open edges · {q?.nonmanifold_edges ?? "unknown"} edges shared by too many faces.</li>}
        {refused && <li>{refused}</li>}
        {q?.warnings?.filter(w => !(screen && /^Thin-region warning/.test(w))
          && !(q.surface_components > 1 && /^\d+ face-connected surface/.test(w))
          && !(pinched && /^Point contacts detected/.test(w))
          && !/^Topology defects:/.test(w)).map((warning, i) => <li key={i}>{warning}</li>)}
        {!!q?.unchecked?.length && <li>Unchecked · {q.unchecked.join(", ")}</li>}
      </ul>
    </details>
  </section>;
}
