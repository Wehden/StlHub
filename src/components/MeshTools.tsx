"use client";
import { Component, useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { contactRefusal } from "@/lib/pointContacts";
import { previewSaveBlocked } from "@/lib/guidedInspection";
import { readApiResponse, requestFailure } from "@/lib/clientResponse";
import { PrintCheck } from "./PrintCheck";
import { CompareCut } from "./CompareCut";
import type { BufferGeometry } from "three";
import { ModelViewer, type PreviewStatus } from "./ModelViewer";
import type { Generation, MeshQuality } from "@/lib/types";
import type { MeshPreview, OperationReport } from "@/lib/meshOperations";

const edits = {
  repair: ["Fix holes", "Close small holes and fix broken edges. Large gaps may need a new model."],
  smooth: ["Smooth surface", "Soften rough patches. Stronger smoothing can blur fine details."],
  resize: ["Resize", "All dimensions change together, including holes and clearances."],
  orient: ["Rotate", "Turn the model for printing and rest its lowest point on the bed."],
  thicken: ["Thicken walls", "For one closed, thin shell. Adds about 0.45 mm per side. Small holes may close."],
  solidify: ["Fill interior", "Fills hollow spaces in a closed model. This can block openings and erase detail."],
} as const;
type Edit = keyof typeof edits;
const field = "min-h-11 rounded-md border border-border bg-surface-2 px-3 text-sm";
const primary = "min-h-11 rounded-md bg-accent px-4 text-sm font-medium text-white disabled:opacity-40";

function EditControls({generation, busy, request, quality, clearError}: {
  clearError: () => void; generation: Generation; busy: boolean; request: (body: object) => Promise<void>; quality?: MeshQuality;
}) {
  const [edit,setEdit] = useState<Edit | null>(null);
  const [axis,setAxis] = useState("x");
  const [degrees,setDegrees] = useState(90);
  const [strength,setStrength] = useState("medium");
  const [sealed,setSealed] = useState(false);
  const [original,setOriginal] = useState(false);
  const [target,setTarget] = useState("");
  const canUseOriginal = Boolean(generation.raw_available) && (edit === "repair" || edit === "smooth");
  const mm = Number(target);
  const valid = Number.isFinite(mm) && mm >= 1 && mm <= 2000;
  const pinched = (quality?.singular_vertices ?? 0) > 0;
  const broken = quality && (quality.boundary_edges > 0 || quality.nonmanifold_edges > 0);
  function preview() {
    if (!edit || busy || (edit === "resize" && !valid)) return;
    const params = edit === "resize" ? {targetLongestMm:mm}
      : edit === "orient" ? {rotation:{axis,degrees}}
      : edit === "smooth" ? {strength,original:canUseOriginal && original}
      : edit === "repair" ? {original:canUseOriginal && original} : {};
    const operation = edit === "solidify" && sealed ? "cavities" : edit;
    void request({generationId:generation.id,operation,...params});
  }
  return <>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-label="Choose an edit">
      {(Object.keys(edits) as Edit[]).map(key =>
        <button key={key} type="button" aria-pressed={edit === key} disabled={busy}
          onClick={() => {clearError();setSealed(false);setOriginal(false);setEdit(edit === key ? null : key);}}
          className="min-h-11 rounded-lg border border-border bg-surface-2 px-2 py-2 text-sm hover:border-accent aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent disabled:opacity-50">
          {edits[key][0]}
        </button>)}
    </div>
    {edit && <div className="space-y-3 rounded-lg bg-background/60 p-3 text-sm">
      {edit === "solidify" && <label className="flex flex-wrap items-center gap-2">Method
        <select className={field + " max-w-full"} disabled={busy} value={sealed ? "sealed" : "rebuild"}
          onChange={e => {clearError(); setSealed(e.target.value === "sealed");}}>
          <option value="rebuild">Rebuild and fill</option>
          <option value="sealed">Fill sealed spaces only</option>
        </select>
      </label>}
      <p className="text-neutral-300">{edit === "solidify" && sealed
        ? "Keep the outside and open holes unchanged. Fills every enclosed space, including any you meant to keep."
        : edits[edit][1]}</p>
      {edit === "smooth" && <label className="flex items-center gap-3">Strength
        <select className={field} disabled={busy} value={strength} onChange={e=>setStrength(e.target.value)}>
          <option value="light">Light</option><option value="medium">Medium</option><option value="strong">Strong</option>
        </select></label>}
      {canUseOriginal && <label className="flex items-center gap-2">
        <input type="checkbox" checked={original} disabled={busy} onChange={e=>setOriginal(e.target.checked)}/>
        Start from the original 3D model before automatic repairs
      </label>}
      {edit === "orient" && <div className="flex flex-wrap gap-2">
        <select aria-label="Rotation axis" disabled={busy} className={field} value={axis} onChange={e=>setAxis(e.target.value)}>
          <option value="x">X axis</option><option value="y">Y axis</option><option value="z">Z axis</option>
        </select>
        <select aria-label="Rotation angle" disabled={busy} className={field} value={degrees} onChange={e=>setDegrees(Number(e.target.value))}>
          <option value={90}>+90°</option><option value={-90}>−90°</option><option value={180}>180°</option>
        </select>
      </div>}
      {edit === "resize" && <>
        <label className="flex flex-wrap items-center gap-2">Longest side (mm)
          <input type="number" min={1} max={2000} step="any" value={target} placeholder="1–2000"
            disabled={busy} aria-invalid={!!target && !valid} onChange={e=>setTarget(e.target.value)}
            className={field + " w-32"}/>
        </label>
        {target && !valid && <p role="alert" className="text-amber-300">Choose a length from 1 to 2000 mm.</p>}
      </>}
      {edit === "solidify" && !sealed && pinched && <p className="text-amber-200">Filling may fuse parts that only touch at a point.</p>}
      {edit === "thicken" && pinched
        ? <p className="text-amber-200">Separate or join the touching surfaces before thickening.</p>
        : edit === "thicken" && broken
        ? <p className="text-amber-200">Thickening needs a closed surface. Try Fix holes first.</p>
        : edit === "thicken" && (quality?.surface_components ?? 0) > 1
        ? <p className="text-amber-200">These may be separate parts or hollow spaces. Check a cross-section. To fill every enclosed space, choose Fill interior → Fill sealed spaces only.</p>
        : <button type="button" disabled={busy || (edit === "resize" && !valid)} onClick={preview} className={primary}>Preview change</button>}
    </div>}
  </>;
}

function dimensions(values: number[]) {
  return values.map(value => Number(value.toPrecision(6))).join(" × ");
}

function EditSize({ values }: { values: { before_mm: number[]; after_mm: number[] } }) {
  return <div className="space-y-1 text-sm">
    <p>Before (X × Y × Z) · {dimensions(values.before_mm)} mm</p>
    <p>After (X × Y × Z) · {dimensions(values.after_mm)} mm</p>
  </div>;
}

function EditOutcome({ report }: { report: OperationReport }) {
  const movement = report.max_displacement_mm;
  const smooth = report.operation === "smooth";
  return <div className="space-y-1 text-sm">
    {!report.can_save && <p role="alert" className="text-amber-200">This edit failed the shape checks. Your version is unchanged.</p>}
    {report.cavities && <p className="text-amber-200">
      {report.cavities.voids_mm3.length} sealed {report.cavities.voids_mm3.length === 1 ? "space" : "spaces"} filled.
      {" "}Outside unchanged. Model volume · {Number((report.cavities.before_mm3 / 1000).toPrecision(4))} → {Number((report.cavities.after_mm3 / 1000).toPrecision(4))} cm³.
    </p>}
    {report.resize && <>
      <EditSize values={report.resize} />
      <p>Uniform scale · {Number(report.resize.factor.toPrecision(6))}×</p>
      <p className="text-neutral-300">Each view fits its model independently. Compare the dimensions above.</p>
    </>}
    {report.thicken && <>
      <EditSize values={report.thicken} />
      {report.thicken.genus_before !== report.thicken.genus_after &&
        <p className="text-amber-200">Some openings may have closed. Check the ones you need.</p>}
    </>}
    {smooth && report.can_save && <p>{movement === 0 ? "Smoothing left the shape unchanged."
      : `Smoothing moved the surface up to ${movement < 0.01 ? movement.toPrecision(2) : movement.toFixed(2)} mm.`}</p>}
    {report.material_change && report.can_save && !smooth && !report.resize && !report.cavities &&
      <p className="text-amber-200">Largest sampled change · {movement.toFixed(2)} mm</p>}
    {report.operation === "repair" && report.can_save && !report.input_watertight && report.watertight &&
      <p>Repair closed the surface. Check that the openings you need are still there.</p>}
    <PrintCheck report={report} preview />
  </div>;
}

export function MeshReport({ report, saved = false }: { report: OperationReport; saved?: boolean }) {
  return (
    <div className="space-y-1 text-xs text-neutral-300">
      <details>
      <summary className="cursor-pointer py-2">Edit details</summary>
      <p>
        {report.watertight ? "Watertight" : "Not watertight"} ·{" "}
        {report.faces_in.toLocaleString()} → {report.faces_out.toLocaleString()}{" "}
        triangles
      </p>
      {saved && report.resize && <EditSize values={report.resize} />}
      {report.thicken && (
        <div className="space-y-1 text-sm">
          <p className="font-medium text-amber-300">
            Surface topology (genus) · {report.thicken.genus_before} → {report.thicken.genus_after}
            {report.thicken.genus_before !== report.thicken.genus_after ? " · Fewer surface tunnels. Check for closed passages." : ""}
          </p>
          <p>Genus counts surface tunnels. Check critical openings in both cross-sections, even if the count stayed the same.</p>
          {saved && <EditSize values={report.thicken} />}
        </div>
      )}
      {report.cavities && <p>Filled spaces · {report.cavities.voids_mm3.map(v => Number(v.toPrecision(5))).join(", ")} mm³</p>}
      {!report.resize && !report.cavities && (
        <p>
          {(report.operation === "repair" || report.operation === "solidify" || report.operation === "thicken")
            ? "Sampled surface change"
            : report.operation === "orient" ? "Shape deformation (rigid movement excluded)" : "Vertex movement"}
          · 95% ≤ {report.p95_displacement_mm.toFixed(3)} mm · Maximum{" "}
          {report.max_displacement_mm.toFixed(3)} mm (
          {report.displacement_measure}).
        </p>
      )}
      {report.volume_change_pct !== null && (
        <p>Volume change: {report.volume_change_pct.toFixed(3)}%</p>
      )}
      {report.details.map((text, i) => (
        <p key={`detail-${i}`}>{text}</p>
      ))}
      {report.warnings.map((text, i) => (
        <p className="text-amber-300" key={`warning-${i}`}>
          {text}
        </p>
      ))}
      </details>
    </div>
  );
}
function EditFailure({ message, quick, temporary }: { message: string; quick?: QuickEdit; temporary?: boolean }) {
  if (quick) {
    // The project route also returns 422 for transport and unexpected failures.
    if (message.startsWith("Couldn’t match this preview") || message.startsWith("Your session needs attention."))
      return <p role="alert" className="text-sm text-amber-200">{message}</p>;
    const reason = refusalReason(quick, message);
    return <div role="alert" className="w-full space-y-1 text-sm text-amber-200">
      <p>{reason ?? (temporary ? "Preview unavailable. Try again later." : "No preview available.")} This version is unchanged.</p>
      {reason && <p>Inspect the walls and openings in Cross-section.</p>}
      <details className="text-xs text-neutral-300">
        <summary className="cursor-pointer py-2">{reason ? quick === "repair" ? "Why repair stopped" : "Why thickening stopped" : "Preview details"}</summary>
        <p className="break-words">{message}</p>
      </details>
    </div>;
  }
  if (!message.startsWith("Repair rejected:") && !message.startsWith("Collapsed triangles remain.")) return <p role="alert" className="text-sm text-red-300">{message}</p>;
  return <div role="alert" className="space-y-1 text-sm text-amber-200">
    <p>{message.startsWith("Collapsed triangles remain.") ? "Some faces collapsed to a line or point." : "Repair couldn’t keep the shape intact."} This version is unchanged.</p>
    <p>Inspect a cross-section for missing walls before trying a different edit.</p>
    <details className="text-xs text-neutral-300">
      <summary className="cursor-pointer py-1">Why repair stopped</summary>
      <p>{message}</p>
    </details>
  </div>;
}

type QuickEdit = "repair" | "thicken";
type EditRequest = { source: string; quick?: QuickEdit };

type EditFailureState = EditRequest & { message: string; temporary: boolean; suggestion?: symbol };

function refusalReason(operation: QuickEdit, message: string) {
  if (message.startsWith("Collapsed triangles remain.")) return "Some faces collapsed to a line or point.";
  if (operation === "repair" && message.startsWith("Repair rejected:")) return "The repair failed its shape checks.";
  if (operation === "thicken") {
    const reason = message.replace(/\. Original retained\.$/, "");
    if (reason === "Offset surface exceeds the reconstruction budget. Try a simpler model") return "This surface is too detailed to thicken here.";
    if (reason === "Thickening would seal a cavity") return "Thicker walls would seal an opening.";
    if (reason === "Thickening would change the shape too much") return "Thicker walls would change the shape too much.";
    if (reason === "Thicker walls still failed the thin-region screen") return "Some walls may still be too thin.";
    if (reason === "Thickness preview failed geometry checks") return "The thicker walls failed their shape checks.";
  }
  return null;
}

function SuggestedEdit({ generation, operation, quick, busy, failure, request }: {
  generation: Generation | null;
  operation: QuickEdit;
  quick?: QuickEdit;
  busy: boolean;
  failure: EditFailureState | null;
  request: (body: object, quick: QuickEdit, suggestion: symbol) => Promise<void>;
}) {
  // Each mounted suggestion belongs to one uninterrupted view of the saved STL.
  // A late error cannot follow the user away and back to the same version.
  const [suggestion] = useState(() => Symbol());
  const trigger = useRef<HTMLButtonElement>(null);
  const failed = failure?.quick === operation && failure.suggestion === suggestion ? failure : null;
  useEffect(() => {
    if (!failed || (document.activeElement !== document.body && document.activeElement !== trigger.current)) return;
    const section = refusalReason(operation, failed.message) &&
      trigger.current?.closest("section")?.parentElement?.querySelector<HTMLButtonElement>("[data-saved-section]");
    (section || trigger.current)?.focus();
  }, [failed, operation]);
  if (!generation?.has_stl) return null;
  const body = { generationId: generation.id, operation };
  return <>
    {failed && <EditFailure message={failed.message} quick={operation} temporary={failed.temporary} />}
    <button ref={trigger} type="button" className={failed
      ? "min-h-11 text-sm text-neutral-300 underline underline-offset-4 disabled:opacity-50"
      : operation === "thicken"
      ? "min-h-11 rounded-md bg-amber-200 px-2 font-medium text-neutral-950 hover:bg-amber-100 disabled:opacity-50"
      : "min-h-11 rounded-md border border-amber-300/60 px-3 text-amber-100 disabled:opacity-50"}
      disabled={busy} onClick={() => void request(operation === "repair" ? { ...body, original: false } : body, operation, suggestion)}>
      {failed ? operation === "repair" ? "Retry repair preview" : "Retry thicker walls preview"
        : operation === "repair" ? "Preview fixing holes" : "Preview thicker walls"}
    </button>
    {quick === operation && <p role="status">{operation === "repair" ? "Trying a repair…" : "Thickening walls…"}</p>}
  </>;
}

export function useMeshEditor(projectId: string, generation: Generation | null, preview: MeshPreview | null,
  onPreview: (preview: MeshPreview | null) => void, onSaved: (child: Generation) => void, accessVersion: RefObject<number>) {
  const [active, setActive] = useState<EditRequest | null>(null);
  const lock = useRef(false);
  const [failure, setFailure] = useState<EditFailureState | null>(null);
  const error = failure?.source === generation?.id ? failure?.message : null;
  async function request(body: object, quick?: QuickEdit, suggestion?: symbol) {
    if (lock.current || !generation || (!("previewId" in body) && preview)) return;
    if ("previewId" in body && (!preview || preview.id !== body.previewId || contactRefusal(preview.report) ||
        previewSaveBlocked(preview.parent, generation.id, preview.created, Date.now()))) return;
    const access = accessVersion.current;
    lock.current = true;
    setActive({ source: generation.id, quick });
    let temporary = false;
    let saveUnconfirmed = "previewId" in body;
    setFailure(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/mesh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      temporary = response.status === 429 || response.status >= 500;
      // A gateway can lose the response after the server commits. Keep
      // explicit refusals and sign-in guidance intact.
      saveUnconfirmed = saveUnconfirmed && !response.redirected &&
        (response.ok || response.status === 408 || response.status >= 500);
      const data = await readApiResponse(response);
      if (access !== accessVersion.current) return;
      if ("previewId" in body) {
        saveUnconfirmed = false;
        const child = data.generation as Generation | undefined;
        if (!child?.has_stl || !child.id || child.project_id !== projectId || child.id === generation.id ||
            child.parent_generation_id !== generation.id)
          throw new Error("Couldn’t confirm the saved version. Reload this project to check it.");
        onSaved(child);
        onPreview(null);
      } else {
        const expected = "operation" in body ? body.operation : null;
        const received = data.preview?.report?.operation;
        if (!data.preview?.id || data.preview.parent !== generation.id ||
            ((expected === "cavities" || received === "cavities") &&
              (received !== expected || data.preview.original !== false || !data.preview.report?.cavities)) ||
            (quick && (data.preview.report?.operation !== quick || data.preview.original !== false)))
          throw new Error("Couldn’t match this preview to the selected version.");
        onPreview(data.preview);
      }
    } catch (error) {
      if (access === accessVersion.current) setFailure({
        source: generation.id, quick, suggestion, temporary: temporary || error instanceof TypeError,
        message: saveUnconfirmed
          ? "Couldn’t confirm the save. Retry this preview or check Versions before starting another edit."
          : requestFailure(error),
      });
    } finally {
      lock.current = false;
      setActive(null);
    }
  }
  const busy = active !== null;
  const quick = active?.source === generation?.id ? active?.quick : undefined;
  const controls = { busy: busy || !!preview, quick, request, generation, failure: error && !preview ? failure : null };
  return {
    busy, quick, request, clearError: () => setFailure(null),
    error: failure?.quick ? null : error,
    repair: generation?.has_stl && <SuggestedEdit {...controls} operation="repair" />,
    thicken: generation?.has_stl && <SuggestedEdit {...controls} operation="thicken" />,
  };
}

export function MeshTools({
  projectId,
  version,
  quality,
  generation,
  preview,
  onPreview,
  editor,
  onSelectSource,
  alternateView,
  onToggleView,
}: {
  projectId: string;
  version: number;
  quality?: MeshQuality;
  generation: Generation | null;
  preview: MeshPreview | null;
  onPreview: (preview: MeshPreview | null) => void;
  alternateView?: string;
  onToggleView?: () => void;
  onSelectSource?: (generationId: string) => void;
  editor: ReturnType<typeof useMeshEditor>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (preview) dialog.current?.showModal();
  }, [preview]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const blocked = preview ? previewSaveBlocked(preview.parent, generation?.id ?? null, preview.created, now) ?? contactRefusal(preview.report) : null;
  const { busy, request, clearError, error } = editor;
  if (!generation?.has_stl) return null;
  return (
    <section className="space-y-3 border-t border-border p-4">
      <h2 className="font-medium">Edit version {version}</h2>
      <EditControls clearError={clearError} key={generation.id} generation={generation} quality={quality} busy={busy} request={request}/>
      {busy && !editor.quick && <p role="status" className="text-sm">Working on your model…</p>}
      {error && !preview && <EditFailure message={error} />}
      {preview && (
        <dialog
          ref={dialog}
          aria-label="Mesh operation preview"
          onCancel={event => {
            // React propagates cancellation from nested section and comparison dialogs.
            if (event.target !== event.currentTarget) return;
            if (busy) event.preventDefault();
            else { clearError(); onPreview(null); }
          }}
          className="m-auto max-h-[96dvh] w-[96vw] max-w-6xl overflow-y-auto rounded-xl border border-border bg-surface p-3 sm:p-5 text-neutral-100 backdrop:bg-black/70 space-y-2"
        >
          <h2 className="font-medium">{preview.report.operation === "cavities" ? "Fill sealed spaces" : edits[preview.report.operation]?.[0] ?? "Edit"} preview
            {preview.parent === generation.id ? " · Version " + version : ""}
            {preview.original ? " · Before automatic repairs" : ""}
          </h2>
          {blocked && <p role="alert" className="text-amber-300">{blocked}</p>}
          {preview.parent !== generation.id && onSelectSource && <button className="rounded border border-accent px-3 py-2 text-sm" onClick={() => onSelectSource(preview.parent)}>Return to source version</button>}
          <EditOutcome report={preview.report} />
          <PreviewComparison
            key={JSON.stringify([projectId, generation.id, preview.parent, preview.id, preview.created])}
            projectId={projectId} preview={preview} busy={busy} blocked={!!blocked} error={error ?? null}
            discard={() => { clearError(); onPreview(null); }}
            save={acceptMaterialChange => void request({ previewId: preview.id, acceptMaterialChange, ...(preview.report.operation === "cavities" && { generationId: generation.id }) })}
          />
          {onToggleView && <button className="py-2 text-xs text-neutral-400 underline" onClick={onToggleView}>Switch to {alternateView}</button>}
        </dialog>
      )}
    </section>
  );
}

// A renderer error belongs to one pane. Keep the dialog and discard action usable.
class PreviewBoundary extends Component<{ children: ReactNode; onFailure: () => void }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailure(); }
  render() { return this.state.failed ? null : this.props.children; }
}

type Side = "Before" | "After";
type Pane = { attempt: number; status: PreviewStatus; geometry?: BufferGeometry };
const initialPane: Pane = { attempt: 0, status: "loading" };

function PreviewPane({ side, url, sections, pane, update }: {
  side: Side; url: string; sections: boolean; pane: Pane;
  update: (side: Side, attempt: number, status: PreviewStatus, geometry?: BufferGeometry) => void;
}) {
  const { attempt, status } = pane;
  const report = useCallback((next: PreviewStatus, geometry?: BufferGeometry) => update(side, attempt, next, geometry), [update, side, attempt]);
  useEffect(() => {
    if (status !== "loading") return;
    const timeout = setTimeout(() => report("failed"), 30_000);
    return () => clearTimeout(timeout);
  }, [report, status]);
  return <div className="min-w-0">
    <p className="mb-1 text-xs">{side}</p>
    <div className={sections ? "h-80" : "h-[clamp(10rem,30dvh,20rem)] md:h-80"}>
      {status === "failed" ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 bg-background p-3 text-center">
          <p role="alert">Couldn’t show the {side.toLowerCase()} view.</p>
          <button type="button" className={field} onClick={() => report("loading")}>Retry {side.toLowerCase()} view</button>
        </div>
      ) : (
        <PreviewBoundary key={attempt} onFailure={() => report("failed")}>
          <ModelViewer url={url} previewSide={sections ? side : undefined} onPreviewStatus={report} />
        </PreviewBoundary>
      )}
    </div>
  </div>;
}

// Remount for each preview and source. A late draw from an older attempt
// cannot unlock the current comparison or restore a previous acknowledgement.
function PreviewComparison({ projectId, preview, busy, blocked, error, discard, save }: {
  projectId: string; preview: MeshPreview; busy: boolean; blocked: boolean; error: string | null;
  discard: () => void; save: (accepted: boolean) => void;
}) {
  const [state, setState] = useState({ Before: initialPane, After: initialPane, accepted: false, compared: false });
  const update = useCallback((side: Side, attempt: number, status: PreviewStatus, geometry?: BufferGeometry) => {
    setState(previous => {
      const pane = previous[side];
      if (pane.attempt !== attempt || (pane.status === "failed" && status !== "loading")) return previous;
      return { ...previous, [side]: { status, geometry, attempt: pane.status === "failed" ? attempt + 1 : attempt }, accepted: false, compared: false };
    });
  }, []);
  const ready = state.Before.status === "ready" && state.After.status === "ready";
  const failed = state.Before.status === "failed" || state.After.status === "failed";
  const compared = useCallback(() => setState(previous => previous.compared ? previous : {...previous, compared: true}), []);
  const needsCut = preview.report.operation === "cavities" && !state.compared;
  const needsAcceptance = preview.report.material_change || ["resize", "thicken", "solidify", "cavities"].includes(preview.report.operation);
  const url = `/api/projects/${projectId}/mesh?preview=${preview.id}`;
  return <>
    {ready && !blocked && state.Before.geometry && state.After.geometry &&
      ["repair", "smooth", "thicken", "solidify", "cavities"].includes(preview.report.operation) &&
      <CompareCut before={state.Before.geometry} after={state.After.geometry} original={preview.original}
        cavities={preview.report.cavities?.heights_mm} onCompared={preview.report.cavities && compared}
        locateGaps={preview.report.operation === "thicken" && !preview.original &&
          preview.report.can_save && preview.report.watertight && preview.report.input_watertight &&
          preview.report.quality?.singular_vertices === 0 && !!preview.report.thicken} />}
    {needsCut && ready && !blocked && <p role="status" className="text-sm">Inspect a shaded cut to enable saving.</p>}
    <div className="grid gap-2 md:grid-cols-2">
      {(["Before", "After"] as const).map(side => (
        <PreviewPane key={side} pane={state[side]} side={side} update={update}
          sections={preview.report.operation === "thicken"} url={side === "Before" ? url + "&original=1" : url} />
      ))}
    </div>
    {!ready && <p role="status" className="text-sm text-neutral-200">
      {failed ? "Retry the missing view or discard this preview." : "Loading both views before you can save…"}
    </p>}
    {error && (
      <p role="alert" className="text-sm text-red-400">
        {error}
      </p>
    )}
    <MeshReport report={preview.report} />
    {!blocked && needsAcceptance && preview.report.can_save && (
      <label className="flex min-h-11 items-center gap-2 text-sm text-amber-200">
        <input
          type="checkbox" className="size-5 shrink-0"
          disabled={!ready || blocked || busy || needsCut}
          checked={state.accepted}
          onChange={e => {
            const accepted = e.target.checked;
            setState(previous => previous.Before.status === "ready" && previous.After.status === "ready"
              ? { ...previous, accepted } : previous);
          }}
        />
        {preview.report.operation === "resize" ? "I accept the new size, including the scaled holes, clearances and wall thickness." :
          preview.report.operation === "thicken" ? "I accept changed dimensions, narrower openings or full closures, and fused details." :
          preview.report.operation === "cavities" ? "I checked the cut and want to fill all sealed spaces." :
          preview.report.operation === "solidify" ? "I inspected the preview and accept filling cavities and the reported surface changes." : "I inspected and accept the reported surface change."}
      </label>
    )}
    <div className="flex flex-wrap gap-3">
      <button
        disabled={busy || blocked || !ready || needsCut || !preview.report.can_save || (needsAcceptance && !state.accepted)}
        onClick={() => save(state.accepted)}
        className="min-h-11 rounded bg-accent px-3 py-2 text-sm text-background disabled:opacity-40"
      >
        Save as new version
      </button>
      <button
        disabled={busy}
        onClick={discard}
        className="min-h-11 text-sm text-neutral-300"
      >
        Discard preview
      </button>
    </div>
  </>;
}
