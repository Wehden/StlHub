"use client";
import { useEffect, useRef, useState } from "react";
import { previewSaveBlocked } from "@/lib/guidedInspection";
import { ModelViewer } from "./ModelViewer";
import type { Generation } from "@/lib/types";
import type { MeshPreview, OperationReport } from "@/lib/meshOperations";

export function MeshReport({ report }: { report: OperationReport }) {
  return (
    <div className="space-y-1 text-xs text-neutral-300">
      <p>
        {report.watertight ? "Watertight" : "Not watertight"} ·{" "}
        {report.faces_in.toLocaleString()} → {report.faces_out.toLocaleString()}{" "}
        triangles
      </p>
      <p>
        {(report.operation === "repair" || report.operation === "solidify")
          ? "Sampled surface change"
          : report.operation === "orient" ? "Shape deformation (rigid movement excluded)" : "Vertex movement"}
        : 95% ≤ {report.p95_displacement_mm.toFixed(3)} mm; maximum{" "}
        {report.max_displacement_mm.toFixed(3)} mm (
        {report.displacement_measure}).
      </p>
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
        Preview an operation on the selected version, then save a separate
        version. Its source stays unchanged. Source: {generation.id}.
      </p>
      {Boolean(generation.raw_available) && (
        <label className="flex gap-2 text-xs">
          <input
            type="checkbox"
            checked={original}
            onChange={(e) => setOriginal(e.target.checked)}
          />
          Use original TRELLIS surface, before repair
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
        <button disabled={busy} onClick={() => void request({ generationId: generation.id, operation: "solidify" })} className="rounded border border-border px-3 py-2 text-xs disabled:opacity-40">Preview make solid</button>
        <p className="text-xs text-neutral-400">For sculptures with an unwanted hollow skin. Fills cavities and may close small gaps or alter fine detail. Uses the selected STL; requires a closed surface. Preview and acknowledge before saving a new version.</p>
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
              : preview.report.operation === "orient" ? "Orientation" : preview.report.operation === "solidify" ? "Make solid" : "Repair"}{" "}
            preview · source version {preview.parent.slice(0, 8)}
            {preview.original ? " · original TRELLIS surface" : ""}
          </p>
          {onToggleView && <button className="rounded border border-border px-3 py-2 text-xs" onClick={onToggleView}>Switch to {alternateView}</button>}
          {blocked && <p role="alert" className="text-amber-300">{blocked}</p>}
          {preview.parent !== generation.id && onSelectSource && <button className="rounded border border-accent px-3 py-2 text-sm" onClick={() => onSelectSource(preview.parent)}>Return to source version</button>}
          <div className="grid gap-2 md:grid-cols-2">
            <div>
              <p className="mb-1 text-xs">Before</p>
              <div className="h-80">
                <ModelViewer
                  url={`/api/projects/${projectId}/mesh?preview=${preview.id}&original=1`}
                />
              </div>
            </div>
            <div>
              <p className="mb-1 text-xs">After</p>
              <div className="h-80">
                <ModelViewer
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
          <MeshReport report={preview.report} />
          {preview.report.material_change && (
            <label className="flex gap-2 text-xs text-amber-300">
              <input
                type="checkbox"
                checked={acceptedId === preview.id}
                onChange={(e) =>
                  setAcceptedId(e.target.checked ? preview.id : null)
                }
              />
              {preview.report.operation === "solidify" ? "I inspected the preview and accept filling cavities and the reported surface changes." : "I inspected and accept the reported surface change."}
            </label>
          )}
          <div className="flex gap-3">
            <button
              disabled={
                busy ||
                Boolean(blocked) ||
                !preview.report.can_save ||
                (preview.report.material_change && acceptedId !== preview.id)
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
