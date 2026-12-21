"use client";
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { previewSaveBlocked } from "@/lib/guidedInspection";
import { PrintCheck } from "./PrintCheck";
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
  const [original,setOriginal] = useState(false);
  const [target,setTarget] = useState("");
  const canUseOriginal = Boolean(generation.raw_available) && (edit === "repair" || edit === "smooth");
  const mm = Number(target);
  const valid = Number.isFinite(mm) && mm >= 1 && mm <= 2000;
  const incompatible = quality && (quality.surface_components > 1 || quality.boundary_edges > 0 || quality.nonmanifold_edges > 0);
  function preview() {
    if (!edit || busy || (edit === "resize" && !valid)) return;
    const params = edit === "resize" ? {targetLongestMm:mm}
      : edit === "orient" ? {rotation:{axis,degrees}}
      : edit === "smooth" ? {strength,original:canUseOriginal && original}
      : edit === "repair" ? {original:canUseOriginal && original} : {};
    void request({generationId:generation.id,operation:edit,...params});
  }
  return <>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-label="Choose an edit">
      {(Object.keys(edits) as Edit[]).map(key =>
        <button key={key} type="button" aria-pressed={edit === key} disabled={busy}
          onClick={() => {clearError();setOriginal(false);setEdit(edit === key ? null : key);}}
          className="min-h-11 rounded-lg border border-border bg-surface-2 px-2 py-2 text-sm hover:border-accent aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent disabled:opacity-50">
          {edits[key][0]}
        </button>)}
    </div>
    {edit && <div className="space-y-3 rounded-lg bg-background/60 p-3 text-sm">
      <p className="text-neutral-300">{edits[edit][1]}</p>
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
      {edit === "thicken" && incompatible
        ? <p className="text-amber-200">This version needs a single closed surface. Inspect the gaps first.</p>
        : <button type="button" disabled={busy || (edit === "resize" && !valid)} onClick={preview} className={primary}>Preview change</button>}
    </div>}
  </>;
}

function dimensions(values: number[]) {
  return values.map(value => Number(value.toPrecision(6))).join(" × ");
}

export function MeshReport({ report }: { report: OperationReport }) {
  return (
    <div className="space-y-1 text-xs text-neutral-300">
      {report.resize && (
        <div className="space-y-1 text-sm">
          <p>Before (X × Y × Z) · {dimensions(report.resize.before_mm)} mm</p>
          <p>After (X × Y × Z) · {dimensions(report.resize.after_mm)} mm</p>
          <p>Uniform scale · {Number(report.resize.factor.toPrecision(6))}×</p>
        </div>
      )}
      {!report.can_save && <p role="alert" className="text-amber-200">This edit failed the shape checks. The original is unchanged.</p>}
      {report.material_change && report.can_save && report.operation !== "resize" &&
        <p className="text-amber-200">{report.operation === "smooth" ? "Largest vertex movement" : "Largest sampled change"} · {report.max_displacement_mm.toFixed(2)} mm</p>}
      {report.thicken && report.thicken.genus_before !== report.thicken.genus_after && (
        <p className="text-sm text-amber-200">Some openings may have closed. Compare both cross-sections.</p>
      )}
      <details>
      <summary className="cursor-pointer py-2">Edit details</summary>
      <p>
        {report.watertight ? "Watertight" : "Not watertight"} ·{" "}
        {report.faces_in.toLocaleString()} → {report.faces_out.toLocaleString()}{" "}
        triangles
      </p>
      {report.thicken && (
        <div className="space-y-1 text-sm">
          <p className="font-medium text-amber-300">
            Surface topology (genus) · {report.thicken.genus_before} → {report.thicken.genus_after}
            {report.thicken.genus_before !== report.thicken.genus_after ? " · Fewer surface tunnels. Check for closed passages." : ""}
          </p>
          <p>Genus counts surface tunnels. Check critical openings in both cross-sections, even if the count stayed the same.</p>
          <p>Before (X × Y × Z) · {dimensions(report.thicken.before_mm)} mm</p>
          <p>After (X × Y × Z) · {dimensions(report.thicken.after_mm)} mm</p>
        </div>
      )}
      {!report.resize && (
        <p>
          {(report.operation === "repair" || report.operation === "solidify" || report.operation === "thicken")
            ? "Sampled surface change"
            : report.operation === "orient" ? "Shape deformation (rigid movement excluded)" : "Vertex movement"}
          : 95% ≤ {report.p95_displacement_mm.toFixed(3)} mm; maximum{" "}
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
export function MeshTools({
  projectId,
  version,
  quality,
  generation,
  preview,
  onPreview,
  onSaved,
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
  onSaved: (generationId: string) => Promise<void>;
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
  const blocked = preview ? previewSaveBlocked(preview.parent, generation?.id ?? null, preview.created, now) : null;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{source: string; message: string} | null>(null);
  const error = failure?.source === generation?.id ? failure?.message : null;
  async function request(body: object) {
    if ("previewId" in body && preview && previewSaveBlocked(preview.parent, generation?.id ?? null, preview.created, Date.now())) return;
    setBusy(true);
    setFailure(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/mesh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Mesh operation failed");
      if (data.preview) onPreview(data.preview);
      else {
        onPreview(null);
        await onSaved(data.generation.id);
      }
    } catch (error) {
      if (generation) setFailure({
        source: generation.id,
        message: error instanceof Error ? error.message : "Mesh operation failed",
      });
    } finally {
      setBusy(false);
    }
  }
  if (!generation?.has_stl) return null;
  return (
    <section className="space-y-3 border-t border-border p-4">
      <h2 className="font-medium">Edit version {version}</h2>
      <EditControls clearError={() => setFailure(null)} key={generation.id} generation={generation} quality={quality} busy={busy} request={request}/>
      {busy && (
        <p role="status" className="text-xs">
          Working on your model…
        </p>
      )}
      {error && !preview && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}
      {preview && (
        <dialog
          ref={dialog}
          aria-label="Mesh operation preview"
          onCancel={event => { if (busy) event.preventDefault(); else { setFailure(null); onPreview(null); } }}
          className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-6xl overflow-y-auto rounded-xl border border-border bg-surface p-6 text-neutral-100 backdrop:bg-black/70 space-y-3"
        >
          <h2 className="font-medium">{edits[preview.report.operation]?.[0] ?? "Edit"} preview
            {preview.parent === generation.id ? " · Version " + version : ""}
            {preview.original ? " · Before automatic repairs" : ""}
          </h2>
          {onToggleView && <button className="rounded border border-border px-3 py-2 text-xs" onClick={onToggleView}>Switch to {alternateView}</button>}
          {blocked && <p role="alert" className="text-amber-300">{blocked}</p>}
          {preview.parent !== generation.id && onSelectSource && <button className="rounded border border-accent px-3 py-2 text-sm" onClick={() => onSelectSource(preview.parent)}>Return to source version</button>}
          <PrintCheck report={preview.report} />
          {preview.report.operation === "resize" && (
            <div className="space-y-2">
              <MeshReport report={preview.report} />
              <p className="text-sm text-amber-300">Each view fits its model independently, so the two may look identical. Compare the dimensions above.</p>
            </div>
          )}
          <PreviewComparison
            key={JSON.stringify([projectId, generation.id, preview.parent, preview.id, preview.created])}
            projectId={projectId} preview={preview} busy={busy} blocked={!!blocked} error={error ?? null}
            discard={() => { setFailure(null); onPreview(null); }}
            save={acceptMaterialChange => void request({ previewId: preview.id, acceptMaterialChange })}
          />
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
type Pane = { attempt: number; status: PreviewStatus };
const initialPane: Pane = { attempt: 0, status: "loading" };

function PreviewPane({ side, url, sections, pane, update }: {
  side: Side; url: string; sections: boolean; pane: Pane;
  update: (side: Side, attempt: number, status: PreviewStatus) => void;
}) {
  const { attempt, status } = pane;
  const report = useCallback((next: PreviewStatus) => update(side, attempt, next), [update, side, attempt]);
  useEffect(() => {
    if (status !== "loading") return;
    const timeout = setTimeout(() => report("failed"), 30_000);
    return () => clearTimeout(timeout);
  }, [report, status]);
  return <div className="min-w-0">
    <p className="mb-1 text-xs">{side}</p>
    <div className="h-80">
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
  const [state, setState] = useState({ Before: initialPane, After: initialPane, accepted: false });
  const update = useCallback((side: Side, attempt: number, status: PreviewStatus) => {
    setState(previous => {
      const pane = previous[side];
      if (pane.attempt !== attempt || (pane.status === "failed" && status !== "loading")) return previous;
      return { ...previous, [side]: { status, attempt: pane.status === "failed" ? attempt + 1 : attempt }, accepted: false };
    });
  }, []);
  const ready = state.Before.status === "ready" && state.After.status === "ready";
  const failed = state.Before.status === "failed" || state.After.status === "failed";
  const needsAcceptance = preview.report.material_change || preview.report.operation === "resize";
  const url = `/api/projects/${projectId}/mesh?preview=${preview.id}`;
  return <>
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
    {preview.report.operation !== "resize" && <MeshReport report={preview.report} />}
    {needsAcceptance && (
      <label className="flex gap-2 text-xs text-amber-300">
        <input
          type="checkbox"
          disabled={!ready || blocked || busy}
          checked={state.accepted}
          onChange={e => {
            const accepted = e.target.checked;
            setState(previous => previous.Before.status === "ready" && previous.After.status === "ready"
              ? { ...previous, accepted } : previous);
          }}
        />
        {preview.report.operation === "resize" ? "I accept the new size, including the scaled holes, clearances and wall thickness." :
          preview.report.operation === "thicken" ? "I accept changed dimensions, narrower openings or full closures, and fused details." :
          preview.report.operation === "solidify" ? "I inspected the preview and accept filling cavities and the reported surface changes." : "I inspected and accept the reported surface change."}
      </label>
    )}
    <div className="flex flex-wrap gap-3">
      <button
        disabled={busy || blocked || !ready || !preview.report.can_save || (needsAcceptance && !state.accepted)}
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
