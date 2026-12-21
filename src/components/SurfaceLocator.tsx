import { useRef, useState } from "react";
import type { BufferGeometry } from "three";
import type { SurfaceExample } from "@/lib/stlCheck";
import { surfaceLocation } from "@/lib/surfaceLocation";
import { Plot } from "./SectionInspector";

const button = "min-h-11 rounded-md border border-border bg-background px-3 text-sm disabled:opacity-40";
const axes = "XYZ";

export function SurfaceLocator({ geometry, examples, count }: {
  geometry: BufferGeometry; examples: SurfaceExample[]; count: number;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState<number | null>(null);
  const [detail, setDetail] = useState(false);
  const vertices = geometry.getAttribute("position").array;
  const box = geometry.boundingBox;
  if (!box || geometry.index || !(vertices instanceof Float32Array)) return null;
  const n = index ?? 0;
  const location = surfaceLocation(vertices, examples[n].face);
  const min = box.min.toArray(), max = box.max.toArray();
  function select(i: number) {
    setDetail(false);
    setIndex(i);
  }
  return <>
    <button type="button" aria-haspopup="dialog" aria-expanded={index !== null}
      className="min-h-11 text-sm text-amber-100 underline underline-offset-4"
      onClick={() => { modal.current?.showModal(); select(0); }}>Locate surfaces</button>
    <dialog ref={modal} aria-label="Surface locations" onClose={() => setIndex(null)}
      className="m-auto max-h-[94dvh] w-[min(94vw,42rem)] space-y-3 overflow-auto rounded-xl border border-border bg-surface p-4 text-sm text-neutral-200 backdrop:bg-black/70">
      <header className="flex items-center justify-between gap-2">
        <h2 className="font-medium">Surface locations</h2>
        <button type="button" className={button} onClick={() => modal.current?.close()}>Close</button>
      </header>
      <p>The ring marks a point on one surface.</p>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <p role="status" className="text-amber-200">Example {n + 1} of {examples.length}</p>
        {location && <button type="button" className={button} onClick={() => setDetail(!detail)}>
          {detail ? "Full cut" : "Zoom in"}</button>}
      </div>
      {index !== null && (location ?
        <SurfaceCut key={n + "-" + detail} vertices={vertices} location={location} min={min} max={max} detail={detail} />
        : <p role="status">This triangle is too small to locate in the viewer.</p>)}
      {examples.length > 1 && <div className="flex justify-between gap-2">
        <button type="button" className={button} disabled={n === 0} onClick={() => select(n - 1)}>Previous</button>
        <button type="button" className={button} disabled={n === examples.length - 1} onClick={() => select(n + 1)}>Next</button>
      </div>}
      {location && <details className="text-xs text-neutral-300">
        <summary className="cursor-pointer py-2">Coordinates and groups</summary>
        <p className="break-words">STL position · {Array.from(axes, (axis, i) =>
          axis + " " + Number((i === location.axis ? location.position :
            location.marker[i === location.u ? 0 : 1]).toPrecision(8))).join(" · ")} mm</p>
        <p>Showing {examples.length} of {count.toLocaleString()} surface groups. Surfaces can overlap or enclose a hollow space.</p>
      </details>}
    </dialog>
  </>;
}

function SurfaceCut({ vertices, location, min, max, detail }: {
  vertices: Float32Array; location: NonNullable<ReturnType<typeof surfaceLocation>>;
  min: number[]; max: number[]; detail: boolean;
}) {
  const { u, v, axis, position, marker, length } = location;
  const w = max[u] - min[u], h = max[v] - min[v];
  if (!(w > 0 && h > 0 && Number.isFinite(w + h))) return <p>This cut has no visible area.</p>;
  const width = detail ? Math.min(Math.max(w, h) / 2, Math.max(length * 5, 1)) : w;
  const height = detail ? width * 0.6 : h;
  const left = detail ? marker[0] - width / 2 : min[u];
  const top = detail ? marker[1] + height / 2 : max[v];
  return <>
    <Plot label="Saved STL" vertices={vertices} axis={axis} position={position} probe={null}
      locate marker={marker} width={width} height={height} left={left} top={top} />
    <p className="text-xs text-neutral-300">Cut {axes[axis]} · {Number(position.toFixed(2))} mm</p>
  </>;
}
