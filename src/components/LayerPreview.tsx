"use client";

import { useEffect, useRef, useState } from "react";
import type { BufferGeometry } from "three";
import { checkedGrid, layerHeight, readLayerPaths, recordBytes, type LayerPaths } from "@/lib/layerPaths";
import { scanTriangles, sectionBuffer } from "@/lib/stlSection";

const button = "rounded-md border border-border bg-surface-2 px-3 py-2 text-sm hover:border-accent disabled:opacity-50";
type Model = { geometry: BufferGeometry; generation: string; version: number; source: ArrayBuffer };

export function LayerPreview({ geometry, generation, version, source }: Model) {
  const box = geometry.boundingBox!;
  const [width, depth, height] = box.getSize(box.min.clone()).toArray();
  const dimensions = [width, depth, height].map(value => Number(value.toFixed(2))).join(" × ");
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [paths, setPaths] = useState<(LayerPaths & { layers: number }) | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function run() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    try {
      const hash = await crypto.subtle.digest("SHA-256", source);
      const digest = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
      if (controller.signal.aborted) return;
      const response = await fetch("/api/files/" + encodeURIComponent(generation) + "/layers", {
        method: "POST", headers: { "X-STL-SHA256": digest }, signal: controller.signal,
      });
      if (!response.ok) {
        const reason = await response.json().catch(() => null);
        setError(reason?.error || "Couldn’t slice this model. Check it in your slicer.");
        return;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!controller.signal.aborted) {
        const result = readLayerPaths(bytes, digest);
        const layers = checkedGrid(result, width, depth, height);
        setPaths({ ...result, layers });
      }
    } catch {
      if (!controller.signal.aborted) setError("Layer preview unavailable. Check the STL in your slicer.");
    } finally {
      setPending(false);
      request.current = null;
    }
  }
  return <>
    <button className={button} aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>Preview layers</button>
    <dialog ref={dialog} aria-label="Example slice" className="m-auto max-h-[95dvh] w-[min(94vw,48rem)] space-y-3 overflow-auto rounded-xl border border-border bg-surface p-4 text-sm text-neutral-200 backdrop:bg-black/70">
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-base font-medium">Example slice · Version {version}</h2>
        <button className={button} onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <div className="space-y-1 text-xs text-neutral-300">
        <p>X × Y × Z · {dimensions} mm (assumed)</p>
        <details>
          <summary className="cursor-pointer py-1">Example settings · Your slicer may differ</summary>
          <p>PrusaSlicer 2.5 Classic · 0.4 mm nozzle · 0.2 mm layers · Thin wall detection and supports off</p>
        </details>
      </div>
      {!paths && <>
        <p>Compare your STL with one example slice. Hide the outline to see just the planned paths.</p>
        <button disabled={pending} className={button} onClick={run}>{pending ? "Slicing…" : "Slice this version"}</button>
        {pending && <p role="status">You can close this window while the slice runs.</p>}
        {error && <p role="alert" className="text-amber-200">{error}</p>}
      </>}
      {paths && <Compare paths={paths} geometry={geometry} />}
    </dialog>
  </>;
}

function Compare({ paths, geometry }: { paths: LayerPaths & { layers: number }; geometry: BufferGeometry }) {
  const { summary, layers, offsets } = paths;
  const [layer, setLayer] = useState(summary.issues[0]?.layer ?? Math.ceil(layers / 2));
  const [overlay, setOverlay] = useState(true);
  const [zoom, setZoom] = useState(false);
  const issue = summary.issues.find(i => i.layer === layer);
  const count = (offsets[layer + 1] - offsets[layer]) / recordBytes;
  let wallCount = 0;
  for (let i = offsets[layer]; i < offsets[layer + 1]; i += recordBytes)
    if (paths.view.getUint8(i + 2) === 1) wallCount++;
  const z = (layer * layerHeight).toFixed(1);
  const segments = (n: number, label: string) => `${n} ${label} segment${n === 1 ? "" : "s"}`;
  const step = (value: number) => { setLayer(value); setZoom(false); };
  return <>
    {summary.issues.length > 0 && <div className="flex flex-wrap items-center gap-2">
      <strong className="text-amber-200">Suggested checks</strong>
      {summary.issues.map(i => <button className={button + " aria-pressed:border-amber-300"} key={i.layer}
        aria-pressed={i.layer === layer} onClick={() => step(i.layer)}>{(i.layer * layerHeight).toFixed(1)} mm</button>)}
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label className="flex items-center gap-2 text-sky-200"><input type="checkbox" checked={overlay} onChange={e => setOverlay(e.target.checked)} />STL outline</label>
      <span className="text-emerald-300">Walls</span>
      <span className="text-purple-300">Fill</span>
      <button className={button} onClick={() => setZoom(!zoom)}>{zoom ? "Fit model" : issue ? "Zoom to spot" : "Zoom in"}</button>
    </div>
    <div className="text-sm" role="status">Layer {layer} of {layers} · {z} mm{overlay && ` · Cut at ${((layer - 0.5) * layerHeight).toFixed(1)} mm`}</div>
    <LayerDrawing key={[layer, +zoom].join("-")} {...{ geometry, paths, layer, overlay, zoom }} />
    <div className="flex items-center gap-2">
      <button className={button} aria-label="Previous layer" disabled={layer === 1} onClick={() => step(layer - 1)}>←</button>
      <input type="range" className="min-h-10 min-w-0 flex-1" min={1} max={layers} value={layer} aria-label="Layer"
        aria-valuetext={`Layer ${layer} at ${z} mm`} onChange={e => step(Number(e.target.value))}/>
      <button className={button} aria-label="Next layer" disabled={layer === layers} onClick={() => step(layer + 1)}>→</button>
    </div>
    <div role="status" className="space-y-1">
      {issue ? <p className="text-amber-200">No path near the marked edge. Check this spot in your slicer.</p> :
        overlay && count > 0 && <p>Look for sections of the dashed outline with no nearby path.</p>}
      {count ? <p className="text-xs text-neutral-300">{segments(wallCount, "wall")} · {segments(count - wallCount, "fill")}</p> :
        <p className="text-amber-200">No extrusion paths at this height</p>}
    </div>
    <p className="text-xs text-neutral-300">Compared {summary.sampled - summary.ambiguous} heights.{summary.ambiguous > 0 && ` Skipped ${summary.ambiguous} uncertain cuts.`} Other gaps can go undetected. Check your own layer preview before printing.</p>
  </>;
}

function LayerDrawing({ geometry, paths, layer, overlay, zoom }: {
  geometry: BufferGeometry; paths: LayerPaths; layer: number; overlay: boolean; zoom: boolean;
}) {
  const hint = paths.summary.issues.find(i => i.layer === layer);
  const [center, setCenter] = useState({ x: hint?.x ?? 128, y: hint?.y ?? 128 });
  const box = geometry.boundingBox!;
  const halfWidth = (box.max.x - box.min.x) / 2;
  const halfDepth = (box.max.y - box.min.y) / 2;
  const scale = Math.min(560 / halfWidth, 330 / halfDepth) * 4;
  const pan = (dx: number, dy: number) => setCenter(prev => ({
    x: Math.max(128 - halfWidth, Math.min(128 + halfWidth, prev.x + dx / scale)),
    y: Math.max(128 - halfDepth, Math.min(128 + halfDepth, prev.y + dy / scale)),
  }));
  return <div className="relative rounded-lg bg-[#0d1621]">
    <LayerCanvas key={[+overlay, center.x, center.y].join("-")} {...{ geometry, paths, layer, overlay, zoom, center }} />
    {zoom && <div className="flex flex-wrap justify-center gap-1 py-1">
      <button className={button} aria-label="Pan left" onClick={() => pan(-300, 0)}>←</button>
      <button className={button} aria-label="Pan up" onClick={() => pan(0, 180)}>↑</button>
      <button className={button} aria-label="Pan down" onClick={() => pan(0, -180)}>↓</button>
      <button className={button} aria-label="Pan right" onClick={() => pan(300, 0)}>→</button>
    </div>}
  </div>;
}

function LayerCanvas({ geometry, paths, layer, overlay, zoom, center }: {
  geometry: BufferGeometry; paths: LayerPaths; layer: number; overlay: boolean; zoom: boolean;
  center: { x: number; y: number };
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [uncertain, setUncertain] = useState(false);
  const [status, setStatus] = useState("Drawing layer…");
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    const vertices = geometry.getAttribute("position").array;
    if (!ctx || !(vertices instanceof Float32Array)) {
      const frame = requestAnimationFrame(() => setStatus("Layer drawing unavailable."));
      return () => cancelAnimationFrame(frame);
    }
    const { summary, offsets, view } = paths;
    const mark = summary.issues.find(i => i.layer === layer);
    const { min, max } = geometry.boundingBox!;
    const width = max.x - min.x, height = max.y - min.y;
    const scale = Math.min(1120 / width, 660 / height) * (zoom ? 4 : 1);
    const x = (value: number) => 600 + (value - (zoom ? center.x : 128)) * scale;
    const y = (value: number) => 360 - (value - (zoom ? center.y : 128)) * scale;
    const section = sectionBuffer(vertices.length / 9);
    const plane = min.z + (layer - 0.5) * layerHeight;
    const dx = 128 - (min.x + max.x) / 2, dy = 128 - (min.y + max.y) / 2;
    let face = 0, frame = 0;
    const draw = () => {
      const end = performance.now() + 5;
      try {
        if (overlay) {
          while (face < vertices.length / 9) {
            const next = Math.min(face + 512, vertices.length / 9);
            scanTriangles(vertices, 2, plane, face, next, section);
            face = next;
            if (performance.now() > end) { frame = requestAnimationFrame(draw); return; }
          }
          setUncertain(section.contacts > 0);
          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = "#97d6fc";
          ctx.lineWidth = 2;
          ctx.beginPath();
          const s = section.segments;
          for (let i = 0; i < 4 * section.count; i += 4) {
            ctx.moveTo(x(s[i] + dx), y(s[i + 1] + dy));
            ctx.lineTo(x(s[i + 2] + dx), y(s[i + 3] + dy));
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
        for (const wall of [false, true]) {
          ctx.beginPath();
          ctx.strokeStyle = wall ? "#50efae" : "#daaaff";
          ctx.lineWidth = 2.6;
          for (let i = offsets[layer]; i < offsets[layer + 1]; i += recordBytes) {
            if ((view.getUint8(i + 2) === 1) !== wall) continue;
            ctx.moveTo(x(view.getUint16(i + 3, true) / 200), y(view.getUint16(i + 5, true) / 200));
            ctx.lineTo(x(view.getUint16(i + 7, true) / 200), y(view.getUint16(i + 9, true) / 200));
          }
          ctx.stroke();
        }
        if (mark) {
          ctx.beginPath();
          ctx.arc(x(mark.x), y(mark.y), 18, 0, 2 * Math.PI);
          ctx.strokeStyle = "#ffba35";
          ctx.lineWidth = 5;
          ctx.stroke();
        }
        setStatus("");
      } catch { setStatus("Layer drawing unavailable. Check this height in your slicer."); }
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [geometry, paths, layer, overlay, zoom, center]);
  return <>
    <canvas ref={canvas} width={1200} height={720} role="img" aria-label={`Planned extrusion for layer ${layer}`}
      className={`block max-h-[45dvh] w-full object-contain ${status ? "invisible" : ""}`} />
    {overlay && uncertain && <p className="text-xs text-amber-200">This cut meets a vertex. Compare nearby layers.</p>}
    {status && <p className="absolute inset-0 grid place-items-center" role="status">{status}</p>}
  </>;
}
