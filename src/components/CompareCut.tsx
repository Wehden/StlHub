"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { BufferGeometry } from "three";
import { cutFrame, cutPair, type CutFrame } from "@/lib/compareCut";
import type { SectionBuffer } from "@/lib/stlSection";

type Props = { before: BufferGeometry; after: BufferGeometry; original: boolean };
type View = { zoom: number; x: number; y: number };
type Mode = "Both" | "Before" | "After";
const fit = { zoom: 1, x: 0, y: 0 };
const button = "min-h-11 rounded-lg border border-border bg-surface-2 px-2 text-sm enabled:hover:border-accent disabled:opacity-40 aria-pressed:border-accent aria-pressed:bg-accent/20";
const mm = (value: number) => Number(value.toPrecision(7));
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

export function CompareCut({ before, after, original }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-haspopup="dialog" aria-expanded={open} className={button}
      onClick={() => { dialog.current?.showModal(); setOpen(true); }}>Compare a cut</button>
    <dialog ref={dialog} aria-label="Compare a cut" onClose={() => setOpen(false)}
      className="m-auto max-h-[98dvh] w-[min(98vw,48rem)] overflow-auto rounded-xl border border-border bg-surface px-2 pb-2 text-sm text-neutral-100 backdrop:bg-black/80 sm:px-4 sm:pb-4">
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-1 bg-surface py-1">
        <h2 className="font-medium">Compare a cut</h2>
        <button type="button" className={button} onClick={() => dialog.current?.close()}>Back to preview</button>
      </header>
      {open && <Cut key={before.uuid + after.uuid} before={before} after={after} original={original} />}
    </dialog>
  </>;
}

function Cut({ before, after, original }: Props) {
  const frame = useMemo(() => cutFrame(before, after), [before, after]);
  const [entry, setEntry] = useState(() => frame ? String(clamp(mm(frame.initial), frame.min, frame.max)) : "");
  const [mode, setMode] = useState<Mode>("Both");
  const [view, setView] = useState(fit);
  if (!frame) return <p role="alert">These shapes can’t be compared at a shared height. Return to the 3D preview.</p>;
  const height = Number(entry);
  const valid = entry !== "" && Number.isFinite(height) && height >= frame.min && height <= frame.max;
  const range = frame.max - frame.min;
  const step = Math.min(0.1, range / 100);
  const select = (value: number) => setEntry(String(clamp(mm(value), frame.min, frame.max)));
  function changeView(zoom: number, dx = 0, dy = 0) {
    const limit = zoom === 1 ? 0 : 0.5;
    setView({ zoom, x: clamp(view.x + dx / zoom, -limit, limit), y: clamp(view.y + dy / zoom, -limit, limit) });
  }
  function focusAt(x: number, y: number) {
    setView({
      zoom: Math.min(view.zoom * 2, 32),
      x: clamp(view.x + (x - 0.5) / (0.9 * view.zoom), -0.5, 0.5),
      y: clamp(view.y - (y - 0.5) / (0.9 * view.zoom), -0.5, 0.5),
    });
  }
  return <>
    {original && <p className="mb-1 text-xs text-neutral-300">Before uses the original shape without automatic repairs.</p>}
    <div className="grid items-start gap-2 min-[530px]:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="mx-auto w-full max-w-[min(42dvh,26rem)] min-[530px]:max-w-none">
        {valid ? <Drawing key={height} frame={frame} height={height} view={view} mode={mode} focusAt={focusAt} /> :
          <p role="alert" className="mb-5 grid aspect-square place-items-center rounded bg-background p-3">Enter a height from {mm(frame.min)} to {mm(frame.max)} mm.</p>}
      </div>
      <div className="min-w-0 space-y-2">
        <div role="group" aria-label="Show outlines" className="grid grid-cols-3 gap-1">
          {(["Both", "Before", "After"] as const).map(label =>
            <button key={label} type="button" className={button} aria-pressed={mode === label} onClick={() => setMode(label)}>
              {label}
              {label !== "Both" && <span aria-hidden className={`mx-auto mt-1 block w-10 border-b-2 ${label === "Before" ? (mode === "Before" ? "border-sky-200" : "border-dashed border-sky-200") : "border-amber-400"}`} />}
            </button>)}
        </div>
        <label className="flex items-center gap-2 text-xs">
          Height above original base (mm)
          <input type="number" step="any" value={entry} min={frame.min} max={frame.max} aria-invalid={!valid}
            onChange={e => setEntry(e.target.value)} className="min-h-10 w-24 shrink-0 rounded border border-border bg-background px-2 text-base" />
        </label>
        <div className="flex items-center gap-2">
          <button type="button" className={button + " min-w-11"} aria-label="Lower cut" disabled={!valid || height <= frame.min}
            onClick={() => select(height - step)}>−</button>
          <input aria-label="Cut height" type="range" min="0" max="1000"
            value={valid ? Math.round(1000 * (height - frame.min) / range) : 500}
            aria-valuetext={valid ? mm(height) + " mm" : "Choose a height"} className="min-h-11 min-w-0 flex-1"
            onChange={e => select(frame.min + range * Number(e.target.value) / 1000)} />
          <button type="button" className={button + " min-w-11"} aria-label="Raise cut" disabled={!valid || height >= frame.max}
            onClick={() => select(height + step)}>+</button>
        </div>
        <div className="grid grid-cols-3 gap-1">
          <button type="button" className={button} disabled={view.zoom >= 32} onClick={() => changeView(view.zoom * 2)}>Zoom in</button>
          <button type="button" className={button} disabled={view.zoom === 1} onClick={() => changeView(view.zoom / 2)}>Zoom out</button>
          <button type="button" className={button} onClick={() => setView(fit)}>Fit</button>
        </div>
        {view.zoom > 1 && <div className="grid grid-cols-4 gap-1">
          <button type="button" className={button} aria-label="Pan left" onClick={() => changeView(view.zoom, -0.25)}>←</button>
          <button type="button" className={button} aria-label="Pan up" onClick={() => changeView(view.zoom, 0, 0.25)}>↑</button>
          <button type="button" className={button} aria-label="Pan down" onClick={() => changeView(view.zoom, 0, -0.25)}>↓</button>
          <button type="button" className={button} aria-label="Pan right" onClick={() => changeView(view.zoom, 0.25)}>→</button>
        </div>}
        <p className="text-xs text-neutral-300">Tap an outline to zoom in. Check printed layers in your slicer.</p>
      </div>
    </div>
  </>;
}

type DrawingProps = { frame: CutFrame; height: number; view: View; mode: Mode; focusAt: (x: number, y: number) => void };
type Pair = { before: SectionBuffer; after: SectionBuffer };
const pixels = 800;

function Drawing({ frame, height, view, mode, focusAt }: DrawingProps) {
  const [result, setResult] = useState<Pair | string | null>(null);
  useEffect(() => {
    const work = cutPair(frame, height);
    let handle: number;
    function scan() {
      const end = performance.now() + 4;
      try {
        do {
          const next = work.next();
          if (next.done) { setResult(next.value); return; }
        } while (performance.now() < end);
        handle = requestAnimationFrame(scan);
      } catch { setResult("Too much detail at this height. Try a nearby cut."); }
    }
    handle = requestAnimationFrame(scan);
    return () => cancelAnimationFrame(handle);
  }, [frame, height]);
  return <div className="relative min-h-32 rounded-lg bg-[#101722]">
    {result && typeof result !== "string" ?
      <Traces key={[mode, view.zoom, view.x, view.y].join("/")} frame={frame} height={height} view={view} mode={mode} focusAt={focusAt} pair={result} /> :
      <div className="pb-5"><p role="status" className="grid aspect-square place-items-center p-3">{result ?? "Comparing…"}</p></div>}
  </div>;
}

function Traces({ frame, height, view, mode, pair, focusAt }: DrawingProps & { pair: Pair }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState("Drawing…");
  const [outside, setOutside] = useState(false);
  const scale = 720 * view.zoom / frame.span;
  const bar = 10 ** Math.floor(Math.log10(240 / scale));
  useEffect(() => {
    const layers = [
      ...(mode === "Before" ? [] : [{ cut: pair.after, before: false }]),
      ...(mode === "After" ? [] : [{ cut: pair.before, before: true }]),
    ];
    const ctx = canvas.current?.getContext("2d");
    const x = (n: number) => pixels / 2 + (n - frame.x - view.x * frame.span) * scale;
    const y = (n: number) => pixels / 2 - (n - frame.y - view.y * frame.span) * scale;
    let handle: number, layer = 0, line = 0, inView = false;
    function draw() {
      if (!ctx) { setStatus("Drawing unavailable."); return; }
      const end = performance.now() + 4;
      try {
        while (layer < layers.length) {
          const { cut, before } = layers[layer];
          // Show all segments in isolation, even tiny loops inside a dash gap.
          const dashed = before && mode === "Both";
          ctx.strokeStyle = before ? "#bae6fd" : "#fbbf24";
          ctx.lineWidth = dashed ? 3 : 5;

          const s = cut.segments;
          while (line < cut.count) {
            ctx.beginPath();
            const stop = Math.min(line + (dashed ? 128 : 512), cut.count);
            for (; line < stop; line++) {
              const i = 4 * line;
              let x1 = x(s[i]), y1 = y(s[i + 1]), x2 = x(s[i + 2]), y2 = y(s[i + 3]);
              if (Math.max(x1, x2) < -3 || Math.min(x1, x2) > pixels + 3 ||
                  Math.max(y1, y2) < -3 || Math.min(y1, y2) > pixels + 3) continue;
              inView = true;
              if (dashed) {
                // STL edges arrive in arbitrary order. Anchor the dashes to
                // the dominant axis so even tiny collinear edges form gaps.
                const dx = x2 - x1, dy = y2 - y1;
                const horizontal = Math.abs(dx) >= Math.abs(dy);
                const delta = horizontal ? dx : dy;
                if (delta === 0) continue;
                if (delta < 0) {
                  [x1, x2] = [x2, x1];
                  [y1, y2] = [y2, y1];
                }
                const ratio = Math.hypot(dx, dy) / Math.abs(delta);
                ctx.setLineDash([10 * ratio, 7 * ratio]);
                ctx.lineDashOffset = (horizontal ? x1 : y1) * ratio;
                ctx.beginPath();
              }
              ctx.moveTo(x1, y1);
              ctx.lineTo(x2, y2);
              if (dashed) ctx.stroke();
            }
            if (!dashed) ctx.stroke();
            if (performance.now() >= end) { handle = requestAnimationFrame(draw); return; }
          }
          layer++;
          line = 0;
        }
        setOutside(!inView && layers.some(({ cut }) => cut.count > 0));
        setStatus("");
      } catch { setStatus("Drawing unavailable."); }
    }
    handle = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(handle);
  }, [frame, pair, view, mode, scale]);
  const missing = [!pair.before.count && "Before", !pair.after.count && "After"].filter(Boolean).join(" and ");
  const uncertain = pair.before.contacts > 0 || pair.after.contacts > 0;
  return <>
    <canvas ref={canvas} width={pixels} height={pixels} className={status ? "invisible block w-full" : "block w-full cursor-zoom-in"}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        focusAt((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
      }}
      role="img" aria-label={`${mode} at ${mm(height)} mm above original base.${mode === "Both" ? " Before dashed, After solid." : ""}`} />
    {status ? <div className="h-5"><p role="status" className="absolute inset-0 grid place-items-center">{status}</p></div> : <>
      <div aria-hidden className="flex h-5 items-center gap-2 text-xs">
        <span className="shrink-0 border-b-2" style={{ width: bar * scale / pixels * 100 + "%" }} />
        {mm(bar)} mm · {view.zoom}×
      </div>
      {outside && <p role="status" className="pointer-events-none absolute inset-0 grid place-items-center p-3 text-center text-sm">
        Outlines outside this view. Pan or choose Fit.
      </p>}
      <p role="status" className={missing || uncertain ? "px-2 pb-1 text-xs text-amber-200" : "sr-only"}>
        {missing ? `No outline at this height for ${missing}. ` : "Both shapes cross this height. "}
        {uncertain && "This cut touches an edge. Try a nearby height."}
      </p>
    </>}
  </>;
}
