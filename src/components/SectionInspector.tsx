import { useEffect, useMemo, useRef, useState } from "react";
import type { BufferGeometry } from "three";
import { probeSection, scanTriangles, sectionAxes, sectionBuffer, type SectionBuffer } from "@/lib/stlSection";

const axes = ["X", "Y", "Z"];
const field = "rounded border border-border bg-background px-2 py-1 text-sm";
const mm = (n: number) => Number(n.toPrecision(8));
type Source = { label: string; vertices: Float32Array; min: number[]; max: number[] };

export function SectionInspector({ geometry, previewSide }: { geometry: BufferGeometry; previewSide?: "Before" | "After" }) {
  const title = previewSide ? previewSide + " preview cross-section" : "Saved STL cross-section";
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const box = geometry.boundingBox;
  const vertices = geometry.getAttribute("position").array;
  if (!box || !(vertices instanceof Float32Array) || geometry.index || vertices.length > 9_000_000) return null;
  const min = box.min.toArray(), max = box.max.toArray();
  const initial = [2, 1, 0].find(i => max[i] > min[i]);
  if (initial === undefined) return null;
  return <>
    <button type="button" aria-label={previewSide ? title : undefined} aria-haspopup="dialog" aria-expanded={open} className={field}
      onClick={() => { dialog.current?.showModal(); setOpen(true); }}>Cross-section</button>
    <dialog ref={dialog} aria-label={title} onClose={() => setOpen(false)}
      className="m-auto max-h-[94dvh] w-[min(94vw,42rem)] overflow-auto rounded-xl border border-border bg-surface p-4 text-sm text-neutral-200 backdrop:bg-black/70">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">{title}</h2>
        <button type="button" className={field} onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {open && <Inspector source={{ vertices, min, max, label: previewSide ? previewSide + " preview" : "Saved STL" }} initial={initial} />}
    </dialog>
  </>;
}

/** Sorted by height so the user can follow the same direction as a layer slider. */
export function SpotInspector({ geometry, spots }: { geometry: BufferGeometry; spots: Float32Array }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState<number | null>(null);
  const ordered = useMemo(() => Array.from({ length: spots.length / 3 }, (_, i) => i * 3)
    .sort((a, b) => spots[a + 2] - spots[b + 2]), [spots]);
  const box = geometry.boundingBox;
  const vertices = geometry.getAttribute("position").array;
  if (!ordered.length || !box || !(vertices instanceof Float32Array)) return null;
  const size = box.getSize(box.min.clone());
  if (!size.x || !size.y || !size.z) return null;
  const n = index ?? Math.floor(ordered.length / 2);
  const offset = ordered[n];
  const x = spots[offset], y = spots[offset + 1], z = spots[offset + 2];
  const height = Number((z - box.min.z).toFixed(2));
  return <>
    <button type="button" aria-haspopup="dialog" aria-expanded={index !== null}
      className={field + " min-h-10 shrink-0"}
      onClick={() => { dialog.current?.showModal(); setIndex(n); }}>Inspect spots</button>
    <dialog ref={dialog} aria-label="Thin spots by height" onClose={() => setIndex(null)}
      className="m-auto max-h-[94dvh] w-[min(94vw,42rem)] space-y-3 overflow-auto rounded-xl border border-border bg-surface p-4 text-sm text-neutral-200 backdrop:bg-black/70">
      <header className="flex items-center justify-between gap-2">
        <h2 className="font-medium">Thin spots by height</h2>
        <button type="button" className={field + " min-h-10"} onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <p className="text-amber-200" role="status">Spot {n + 1} of {ordered.length} · {height} mm above the base</p>
      {index !== null && <Plot key={offset} label="Saved STL" vertices={vertices} axis={2} position={z}
        probe={null} marker={[x, y]} left={box.min.x} top={box.max.y} width={size.x} height={size.y} />}
      <div className="flex items-center gap-2">
        <button type="button" aria-label="Previous spot" disabled={n === 0} className={field + " min-h-11 min-w-11 disabled:opacity-40"} onClick={() => setIndex(n - 1)}>←</button>
        <input className="min-h-11 min-w-0 flex-1" aria-label="Spot by height" type="range" min={1}
          max={ordered.length} value={n + 1} aria-valuetext={`Spot ${n + 1}, ${height} mm above the base`}
          onChange={event => setIndex(Number(event.target.value) - 1)} />
        <button type="button" aria-label="Next spot" disabled={n === ordered.length - 1} className={field + " min-h-11 min-w-11 disabled:opacity-40"} onClick={() => setIndex(n + 1)}>→</button>
      </div>
      <p>The ring marks the spot on the STL. Look for a continuous wall here in your slicer’s layer preview.</p>
      <p className="text-xs text-neutral-400">Match the size and orientation. Height assumes millimetres and no raft.</p>
    </dialog>
  </>;
}

function Inspector({ source, initial }: { source: Source; initial: number }) {
  const [axis, setAxis] = useState(initial);
  return <>
    <label>Cut axis <select className={field} value={axis} onChange={e => setAxis(Number(e.target.value))}>
      {axes.map((name, i) => <option key={name} value={i} disabled={source.min[i] === source.max[i]}>{name}</option>)}
    </select></label>
    <Plane key={axis} {...source} axis={axis} />
    <p className="mt-3 text-xs text-neutral-400">Millimetres assumed. Lines show surfaces. Gaps may be air or material. Check nearby cuts and your slicer layers before printing.</p>
  </>;
}

function Plane({ label, vertices, min, max, axis }: Source & { axis: number }) {
  const [u, v] = sectionAxes(axis);
  const [cut, setCut] = useState(String((min[axis] + max[axis]) / 2));
  const [row, setRow] = useState(String((min[v] + max[v]) / 2));
  const valid = (value: string, i: number) => value !== "" && +value >= min[i] && +value <= max[i];
  const position = valid(cut, axis) ? Number(cut) : null;
  const probe = valid(row, v) ? Number(row) : null;
  if (min[u] === max[u] || min[v] === max[v]) return <p>Section unavailable for a flat projection.</p>;
  return <div className="mt-2 space-y-2">
    <div className="flex flex-wrap gap-3">
      <label>Cut {axes[axis]} (mm) <input type="number" className={field + " w-28"} step="any" min={min[axis]} max={max[axis]}
        value={cut} aria-invalid={position === null} onChange={e => setCut(e.target.value)} /></label>
      <label>Probe {axes[v]} (mm) <input type="number" className={field + " w-28"} step="any" min={min[v]} max={max[v]}
        value={row} aria-invalid={probe === null} onChange={e => setRow(e.target.value)} /></label>
    </div>
    <div className="flex items-center gap-2 text-xs">
      <span>{mm(min[axis])}</span>
      <input type="range" className="min-w-0 flex-1" aria-label="Cut position" min={0} max={1000}
        value={position === null ? 500 : Math.round((position - min[axis]) * 1000 / (max[axis] - min[axis]))}
        aria-valuetext={position === null ? "Enter a valid position" : mm(position) + " mm"}
        onChange={e => setCut(String(min[axis] + (max[axis] - min[axis]) * Number(e.target.value) / 1000))} />
      <span>{mm(max[axis])}</span>
    </div>
    <p className="text-xs">{axes[u]} → {mm(min[u])} to {mm(max[u])} mm · {axes[v]} ↑ {mm(min[v])} to {mm(max[v])} mm</p>
    {probe === null && <p role="alert">Choose a probe row within the displayed vertical range.</p>}
    {position === null ? <p role="alert">Choose a cut between {mm(min[axis])} and {mm(max[axis])} mm.</p> :
      <Plot label={label} key={position} vertices={vertices} axis={axis} position={position} probe={probe}
        width={max[u] - min[u]} height={max[v] - min[v]} left={min[u]} top={max[v]} />}
  </div>;
}

// Fixed drawing coordinates scale together in CSS. Keep the frame independent of
// the cut so the size of an opening can be compared across neighboring planes.
export function Plot({ label, vertices, axis, position, probe, width, height, left, top, marker, locate = false }: {
  locate?: boolean;
  marker?: [number, number];
  label: string; vertices: Float32Array; axis: number; position: number; probe: number | null;
  width: number; height: number; left: number; top: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [result, setResult] = useState<SectionBuffer | string | null>(null);
  const scale = Math.min(1120 / width, 640 / height);
  const x0 = (1200 - width * scale) / 2, y0 = (720 - height * scale) / 2;
  const bar = 10 ** Math.floor(Math.log10(240 / scale));
  useEffect(() => {
    let frame: number, face = 0, line = 0;
    const faces = vertices.length / 9;
    const out = sectionBuffer(faces);
    const ctx = canvas.current?.getContext("2d");
    function draw() {
      if (!ctx) { setResult("Drawing unavailable."); return; }
      const end = performance.now() + 4;
      try {
        while (face < faces) {
          const next = Math.min(face + 512, faces);
          scanTriangles(vertices, axis, position, face, next, out);
          face = next;
          if (performance.now() >= end) { frame = requestAnimationFrame(draw); return; }
        }
        // In a narrow dialog two backing pixels can disappear completely.
        // A missing stroke at the marker would look like a gap in the STL.
        ctx.strokeStyle = locate ? "#d6f6ff" : "#9de3ff";
        ctx.lineWidth = locate ? 1.75 * 1200 / Math.max(200, ctx.canvas.clientWidth) : 2;
        ctx.lineCap = locate ? "round" : "butt";
        const s = out.segments;
        while (line < out.count) {
          ctx.beginPath();
          const until = Math.min(out.count, line + 2048);
          for (; line < until; line++) {
            const i = 4 * line;
            ctx.moveTo(x0 + (s[i] - left) * scale, y0 + (top - s[i + 1]) * scale);
            ctx.lineTo(x0 + (s[i + 2] - left) * scale, y0 + (top - s[i + 3]) * scale);
          }
          ctx.stroke();
          if (performance.now() >= end) { frame = requestAnimationFrame(draw); return; }
        }
        setResult(out);
      } catch (error) {
        setResult(error instanceof Error ? error.message : "Section unavailable.");
      }
    }
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [vertices, axis, position, left, top, x0, y0, scale, locate]);

  const [u] = sectionAxes(axis);
  const ready = result && typeof result !== "string" ? result : null;
  const hits = ready && probe !== null ? probeSection(ready, probe) : null;
  return <>
    <div className="relative rounded bg-[#101722]">
      <canvas ref={canvas} width={1200} height={720} role="img" aria-label={`${label} cut at ${axes[axis]} ${mm(position)} mm`}
        className={ready ? "block w-full" : "invisible block w-full"} />
      {ready && marker && <span aria-hidden="true" className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-amber-300 shadow-[0_0_0_2px_#101722]"
        style={{ left: ((x0 + (marker[0] - left) * scale) / 1200) * 100 + "%", top: ((y0 + (top - marker[1]) * scale) / 720) * 100 + "%" }} />}
      {ready && probe !== null && <div aria-hidden="true" className="absolute inset-x-0 border-t border-dashed border-amber-300"
        style={{ top: ((y0 + (top - probe) * scale) / 720) * 100 + "%" }} />}
      {ready && <span className="absolute bottom-1 left-2 whitespace-nowrap border-b-2 text-xs"
        style={{ width: bar * scale / 12 + "%" }}>{mm(bar)} mm</span>}
    </div>
    <div role="status" className="space-y-1 break-words text-xs">
      {marker && ready && <p className={locate ? "sr-only" : undefined}>Ring center · {axes[sectionAxes(axis)[0]]} {mm(marker[0])} · {axes[sectionAxes(axis)[1]]} {mm(marker[1])} mm</p>}
      {!ready ? result && typeof result === "string" ? result : "Calculating section…" :
        !ready.count ? "No crossing segments at this cut." :
        hits && <p>{axes[u]} crossings along the dashed line ({hits.total}){hits.total > 12 && " · first 12"}
          {hits.total > 0 && " · " + hits.positions.map(mm).join(", ") + " mm"}</p>}
      {Boolean(ready?.contacts || hits?.ambiguous) &&
        <p>Vertices or overlapping edges can make this reading ambiguous. Coplanar faces are skipped. Try a nearby cut or probe row.</p>}
    </div>
  </>;
}
