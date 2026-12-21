import type { MeshQuality, MeshReport } from "@/lib/types";
import type { OperationReport } from "@/lib/meshOperations";
import type { StlCheck } from "@/lib/stlCheck";
import type { ReactNode } from "react";

type Props = {
  report: MeshReport | OperationReport | StlCheck;
  inspect?: ReactNode;
  repair?: ReactNode;
  locate?: ReactNode;
  thicken?: ReactNode;
  preview?: boolean;
  openingRisk?: boolean;
  headingRef?: (heading: HTMLHeadingElement | null) => void;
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
  const collapsed = (q?.degenerate_faces ?? 0) > 0;
  const uncheckedPoints = q?.singular_vertices === null && report.watertight &&
    ("winding_consistent" in report ? report.winding_consistent : !hasWarning(q, /winding/i));
  const broken = ("schema" in report && (!report.winding_consistent || report.positive_volume === false))
    || report.watertight === false || open || Boolean(q?.nonmanifold_edges)
    || hasWarning(q, /winding|non-positive|topology defects/i);
  const rebuilt = "rungs" in report && report.rungs?.some(r => r.name === "voxel remesh" && r.result === "applied");
  const refused = "refused" in report && report.refused;
  const incomplete = !screen || (screen.hits !== undefined && screen.hits < screen.samples);
  const flat = "schema" in report && report.flat;
  const title = flat ? "This shape is flat" : open ? "There are gaps in the surface" : broken ? "The surface needs repair"
    : pinched ? "Surfaces touch at a point"
    : collapsed ? "Some triangles have collapsed"
    : thin ? "Walls may disappear in print" : multiple ? "Check how the parts connect"
    : refused ? "Automatic repair stopped" : rebuilt ? "Check for lost detail"
    : uncheckedPoints ? "Point contacts couldn’t be checked"
    : incomplete ? "Wall check incomplete"
    : q?.status === "needs_review" || q?.warnings?.length ? "Check this model before printing" : null;
  const action = flat ? "Add thickness in your design tool and export a new STL."
    : broken && incomplete ? "Wall thickness is unknown. Look for missing walls in your slicer."
    : pinched ? "Check the joins in your slicer. They may separate in print."
    : thin ? "Look for missing walls in your slicer’s layer preview."
    : broken ? "Check the layers in your slicer."
    : multiple ? "Look for gaps where pieces should join."
    : rebuilt ? "Small openings may have closed."
    : "Check the layers in your slicer.";
  return { title, action, thin, pinched, open, broken, multiple, rebuilt, refused, incomplete, flat, uncheckedPoints };
}

export function PrintCheck({ report, inspect, repair, locate, thicken, preview, openingRisk, headingRef }: Props) {
  const q = report.quality;
  const screen = q?.thin_region_screen;
  const { title, action, thin, pinched, open, broken, multiple, rebuilt, refused, incomplete, flat, uncheckedPoints } = printCheck(report);
  const current = "schema" in report;
  const offer = current && !preview && thin && !broken && !pinched && !!thicken;
  const caution = "Some openings may have closed";
  const headline = title ?? (openingRisk ? caution : null);
  if (!headline && !current) return null;
  return <section aria-label="Print check" className={`space-y-1 rounded-lg border px-3 py-2 text-sm ${headline ? "border-amber-400/30 bg-amber-400/5" : "border-border"}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 ref={headingRef} tabIndex={-1} aria-live="polite" className={headline ? "font-medium text-amber-200" : "font-medium"}>{preview && open && "input_watertight" in report && report.input_watertight === false
        ? "Gaps remain after this edit" : headline ?? "No issues found in these checks"}</h3>
      {!pinched && !broken && !offer && inspect}
    </div>
    {broken && !flat && !pinched && repair}
    {offer && <>
      <p>Openings may close. Check the fit before saving.</p>
      <div className="flex flex-wrap items-center gap-2">{thicken}{inspect}</div>
    </>}
    {openingRisk && <p className="text-amber-200">{title && caution + ". "}Check a cross-section.</p>}
    <p className="text-neutral-200">{offer ? "Check for missing walls in your slicer." : action}</p>
    {uncheckedPoints && title !== "Point contacts couldn’t be checked" && <p>Point contacts couldn’t be checked.</p>}
    {pinched && broken && <p>Some surfaces touch only at a point.</p>}
    {!flat && !broken && incomplete && title !== "Wall check incomplete" && <p>The wall check is incomplete.</p>}
    {(pinched || broken) && thin && <div className="flex flex-wrap items-center justify-between gap-2">
      <p>Thin walls may also disappear.</p>{inspect}
    </div>}
    {multiple && (locate || (thin && <p>Check how the pieces connect.</p>))}
    {rebuilt && (thin || broken || multiple || refused || pinched) && <p>Rebuilding may have closed small openings.</p>}
    <details className="text-xs text-neutral-300">
      <summary className="cursor-pointer py-2 text-neutral-300">Show checks</summary>
      <ul className="list-disc space-y-1 pl-4">
        {current && <li>{report.faces.toLocaleString()} triangles · {report.watertight ? "Closed" : "Open or shared edges"}
          {report.winding_consistent ? "" : " · Some faces are reversed"}
          {report.positive_volume === false ? " · No positive volume" : ""}</li>}
        {current && !pinched && <li>{q?.singular_vertices === 0 ? "No point contacts found." : "Point contacts weren’t checked."}</li>}
        {pinched && <li>Point contacts · {q?.singular_vertices}</li>}
        {screen && <li>{screen.below_screening_distance} of {screen.samples} samples found another surface within {screen.screening_distance_mm} mm. This can be a thin wall or a nearby surface.</li>}
        {incomplete && <li>{screen ? `Only ${screen.hits} samples returned a distance.` : "No wall measurements are available for this version."}</li>}
        {multiple && <li>{q?.surface_components ?? "Several"} separate surfaces. These can be parts, hollow spaces or overlaps.</li>}
        {broken && <li>{q?.boundary_edges ?? "Unknown"} open edges · {q?.nonmanifold_edges ?? "unknown"} edges shared by too many faces.</li>}
        {refused && <li>{refused}</li>}
        {q?.warnings?.filter(w => !(screen && /^Thin-region warning/.test(w))
          && !(q.surface_components > 1 && /^\d+ face-connected surface/.test(w))
          && !(pinched && /^Point contacts detected/.test(w))
          && !(current && /^Point contacts could not/.test(w))
          && !/^Topology defects:/.test(w)).map((warning, i) => <li key={i}>{warning}</li>)}
        {!!q?.unchecked?.length && <li>Unchecked · {q.unchecked.join(", ")}</li>}
      </ul>
    </details>
  </section>;
}
