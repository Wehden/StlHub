"use client";
import { useEffect, useRef, useState } from "react";
import { previewSaveBlocked } from "@/lib/guidedInspection";
import { ModelViewer } from "./ModelViewer";
import type { Generation, MeshQuality } from "@/lib/types";
import type { MeshPreview, OperationReport } from "@/lib/meshOperations";

function ResizeControls({ busy, onPreview }: { busy: boolean; onPreview: (mm: number) => void }) {
  const [target, setTarget] = useState("");
  const mm = Number(target);
  const valid = Number.isFinite(mm) && mm >= 1 && mm <= 2000;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2 text-sm">
        <label className="flex flex-col gap-1">
          Longest side (mm)
          <input type="number" min={1} max={2000} step="any" value={target} placeholder="1–2000"
            disabled={busy} aria-invalid={!!target && !valid} onChange={e => setTarget(e.target.value)}
            className="w-36 rounded border border-border bg-surface-2 px-3 py-2" />
        </label>
        <button type="button" disabled={busy || !valid} onClick={() => onPreview(mm)}
          className="rounded border border-border px-3 py-2 disabled:opacity-40">Preview resize</button>
      </div>
      {target && !valid && <p role="alert" className="text-xs text-amber-300">Choose a length from 1 to 2000 mm.</p>}
      <p className="text-xs text-neutral-300">Uniformly scales the selected saved STL, including holes, clearances and wall thickness. Check fit in your slicer.</p>
    </div>
  );
}

function dimensions(values: number[]) {
  return values.map(value => Number(value.toPrecision(6))).join(" × ");
}

export function ThinRegionWarning({ quality }: { quality?: MeshQuality }) {
  const screen = quality?.thin_region_screen;
  if (!screen || !screen.samples || screen.below_screening_distance <= screen.samples / 4) return null;
  return (
    <div role="alert" className="space-y-1 rounded-lg border border-amber-400/40 bg-amber-400/5 p-3 text-sm text-amber-200">
      <p className="font-medium">Thin walls may disappear in the slicer</p>
      <p>{screen.below_screening_distance} of {screen.samples} samples fell below {screen.screening_distance_mm} mm. Check for missing walls in layer preview before printing.</p>
      {quality?.surface_components === 1 && screen.hits === screen.samples && screen.below_screening_distance >= screen.samples * 0.75 &&
        <p>Try Thicken shell and inspect the openings.</p>}
    </div>
  );
}

export function MeshReport({ report }: { report: OperationReport }) {
  return (
    <div className="space-y-1 text-xs text-neutral-300">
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
      {report.resize ? (
        <div className="space-y-1 text-sm">
          <p>Before (X × Y × Z) · {dimensions(report.resize.before_mm)} mm</p>
          <p>After (X × Y × Z) · {dimensions(report.resize.after_mm)} mm</p>
          <p>Uniform scale · {Number(report.resize.factor.toPrecision(6))}×</p>
        </div>
      ) : (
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
    </div>
  );
}
export function MeshTools({
  projectId,
  generation,
  preview,
  onPreview,
  onSaved,
  onSelectSource,
  alternateView,
  onToggleView,
}: {
  projectId: string;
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
  const needsAcceptance = preview?.report.material_change || preview?.report.operation === "resize";
  const [axis, setAxis] = useState("x");
  const [degrees, setDegrees] = useState(90);
  const [strength, setStrength] = useState("medium");
  const [original, setOriginal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [acceptedId, setAcceptedId] = useState<string | null>(null);
  async function request(body: object) {
    if ("previewId" in body && preview && previewSaveBlocked(preview.parent, generation?.id ?? null, preview.created, Date.now())) return;
    setBusy(true);
    setError("");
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
      setError(
        error instanceof Error ? error.message : "Mesh operation failed",
      );
    } finally {
      setBusy(false);
    }
  }
  if (!generation?.has_stl) return null;
  return (
    <section className="space-y-3 border-t border-border p-4">
      <p className="text-sm font-medium">Mesh tools</p>
      <p className="text-xs text-neutral-400">
        Preview a change, then save a new version. The original stays available.
      </p>
      <ResizeControls key={generation.id} busy={busy} onPreview={targetLongestMm =>
        void request({ generationId: generation.id, operation: "resize", targetLongestMm })} />
      {Boolean(generation.raw_available) && (
        <label className="flex gap-2 text-xs">
          <input
            type="checkbox"
            checked={original}
            onChange={(e) => setOriginal(e.target.checked)}
          />
          Use original TRELLIS surface for repair or smoothing
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          disabled={busy}
          onClick={() =>
            void request({
              generationId: generation.id,
              operation: "repair",
              original: original && Boolean(generation.raw_available),
            })
          }
          className="rounded border border-border px-3 py-2 text-xs disabled:opacity-40"
        >
          Preview repair
        </button>
        <select
          aria-label="Smoothing strength"
          value={strength}
          onChange={(e) => setStrength(e.target.value)}
          className="rounded bg-surface-2 px-2 text-xs"
        >
          <option value="light">Light</option>
          <option value="medium">Medium</option>
          <option value="strong">Strong</option>
        </select>
        <button
          disabled={busy}
          onClick={() =>
            void request({
              generationId: generation.id,
              operation: "smooth",
              strength,
              original: original && Boolean(generation.raw_available),
            })
          }
          className="rounded border border-border px-3 py-2 text-xs disabled:opacity-40"
        >
          Preview smoothing
        </button>
      </div>
      <div className="space-y-2">
        <p className="text-xs text-neutral-300">Check slicer layers for missing walls and whether an opening reaches the intended chamber.</p>
        <button disabled={busy} onClick={() => void request({ generationId: generation.id, operation: "thicken" })} className="rounded border border-border px-3 py-2 text-xs disabled:opacity-40">Preview Thicken shell</button>
        <p className="text-xs text-neutral-400">Expands a thin, closed shell by about 0.45 mm per side. Holes may close.</p>
        <button disabled={busy} onClick={() => void request({ generationId: generation.id, operation: "solidify" })} className="rounded border border-border px-3 py-2 text-xs disabled:opacity-40">Preview make solid</button>
        <p className="text-xs text-neutral-400">Make solid fills cavities in a closed mesh and can bridge gaps.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <select aria-label="Rotation axis" value={axis} onChange={e => setAxis(e.target.value)} className="rounded bg-surface-2 px-2 text-xs">
          <option value="x">X axis</option><option value="y">Y axis</option><option value="z">Z axis</option>
        </select>
        <select aria-label="Rotation angle" value={degrees} onChange={e => setDegrees(Number(e.target.value))} className="rounded bg-surface-2 px-2 text-xs">
          <option value={90}>+90°</option><option value={-90}>−90°</option><option value={180}>180°</option>
        </select>
        <button disabled={busy} onClick={() => void request({ generationId: generation.id, operation: "orient", rotation: { axis, degrees } })} className="rounded border border-border px-3 py-2 text-xs disabled:opacity-40">Preview orientation</button>
      </div>
      <p className="text-xs text-neutral-400">Orientation preserves geometry and places the lowest point on Z=0. Save and select the new version before applying another edit.</p>
      {busy && (
        <p role="status" className="text-xs">
          Processing mesh…
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}
      {preview && (
        <dialog
          ref={dialog}
          aria-label="Mesh operation preview"
          onCancel={() => onPreview(null)}
          className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-6xl overflow-y-auto rounded-xl border border-border bg-surface p-6 text-neutral-100 backdrop:bg-black/70 space-y-3"
        >
          <p className="text-xs">
            {preview.report.operation === "smooth"
              ? `${preview.report.strength} smoothing`
              : preview.report.operation === "resize" ? "Resize" : preview.report.operation === "orient" ? "Orientation" : preview.report.operation === "thicken" ? "Thicken shell" : preview.report.operation === "solidify" ? "Make solid" : "Repair"}{" "}
            preview · source version {preview.parent.slice(0, 8)}
            {preview.original ? " · original TRELLIS surface" : ""}
          </p>
          {onToggleView && <button className="rounded border border-border px-3 py-2 text-xs" onClick={onToggleView}>Switch to {alternateView}</button>}
          {blocked && <p role="alert" className="text-amber-300">{blocked}</p>}
          {preview.parent !== generation.id && onSelectSource && <button className="rounded border border-accent px-3 py-2 text-sm" onClick={() => onSelectSource(preview.parent)}>Return to source version</button>}
          <ThinRegionWarning quality={preview.report.quality} />
          {preview.report.operation === "resize" && (
            <div className="space-y-2">
              <MeshReport report={preview.report} />
              <p className="text-sm text-amber-300">Each view fits its model independently, so the two may look identical. Compare the dimensions above.</p>
            </div>
          )}
          <div className="grid gap-2 md:grid-cols-2">
            <div>
              <p className="mb-1 text-xs">Before</p>
              <div className="h-80">
                <ModelViewer
                  previewSide={preview.report.operation === "thicken" ? "Before" : undefined}
                  url={`/api/projects/${projectId}/mesh?preview=${preview.id}&original=1`}
                />
              </div>
            </div>
            <div>
              <p className="mb-1 text-xs">After</p>
              <div className="h-80">
                <ModelViewer
                  previewSide={preview.report.operation === "thicken" ? "After" : undefined}
                  url={`/api/projects/${projectId}/mesh?preview=${preview.id}`}
                />
              </div>
            </div>
          </div>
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
                checked={acceptedId === preview.id}
                onChange={(e) =>
                  setAcceptedId(e.target.checked ? preview.id : null)
                }
              />
              {preview.report.operation === "resize" ? "I accept the new size, including the scaled holes, clearances and wall thickness." :
                preview.report.operation === "thicken" ? "I accept changed dimensions, narrower openings or full closures, and fused details." :
                preview.report.operation === "solidify" ? "I inspected the preview and accept filling cavities and the reported surface changes." : "I inspected and accept the reported surface change."}
            </label>
          )}
          <div className="flex gap-3">
            <button
              disabled={
                busy ||
                Boolean(blocked) ||
                !preview.report.can_save ||
                (needsAcceptance && acceptedId !== preview.id)
              }
              onClick={() =>
                void request({
                  previewId: preview.id,
                  acceptMaterialChange: acceptedId === preview.id,
                })
              }
              className="rounded bg-accent px-3 py-2 text-xs disabled:opacity-40"
            >
              Save as new version
            </button>
            <button
              disabled={busy}
              onClick={() => onPreview(null)}
              className="text-xs text-neutral-400"
            >
              Discard preview
            </button>
          </div>
        </dialog>
      )}
    </section>
  );
}
