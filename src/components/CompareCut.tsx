"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { BufferGeometry } from "three";
import { addedSpans, cutFrame, cutPair, type CutFrame } from "@/lib/compareCut";
import { filledGaps, type Gap } from "@/lib/filledGaps";
import { CutWidth, type Probe } from "./CutWidth";
import type { SectionBuffer } from "@/lib/stlSection";

type Props = { before: BufferGeometry; after: BufferGeometry; original: boolean; locateGaps: boolean; cavities?: number[]; onCompared?: () => void };
type View = { zoom: number; x: number; y: number };
type Mode = "Both" | "Before" | "After";
const fit = { zoom: 1, x: 0, y: 0 };
const button = "min-h-11 rounded-lg border border-border bg-surface-2 px-2 text-sm enabled:hover:border-accent disabled:opacity-40 aria-pressed:border-accent aria-pressed:bg-accent/20";
const mm = (value: number) => Number(value.toPrecision(7));
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

export function CompareCut({ before, after, original, locateGaps, cavities, onCompared }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-haspopup="dialog" aria-expanded={open} className={cavities ? button + " font-medium text-amber-200 border-amber-300" : button}
      onClick={() => { dialog.current?.showModal(); setOpen(true); }}>Compare a cut</button>
    <dialog ref={dialog} aria-label="Compare a cut" onClose={() => setOpen(false)}
      className="m-auto max-h-[98dvh] w-[min(98vw,48rem)] overflow-auto rounded-xl border border-border bg-surface px-2 pb-2 text-sm text-neutral-100 backdrop:bg-black/80 sm:px-4 sm:pb-4">
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-1 bg-surface py-1">
        <h2 className="font-medium">Compare a cut</h2>
        <button type="button" className={button} onClick={() => dialog.current?.close()}>Back to preview</button>
      </header>
      {open && <Cut key={before.uuid + after.uuid} before={before} after={after} original={original} locateGaps={locateGaps} cavities={cavities} onCompared={onCompared} />}
    </dialog>
  </>;
}

function SpaceCuts({ heights, current, show }: { heights: number[]; current: number; show: (height: number) => void }) {
  return <div className="flex flex-wrap gap-1">
    {heights.map(h => <button key={h} aria-pressed={current === h} className={button} type="button"
      onClick={() => show(h)}>{Number(h.toPrecision(4))} mm</button>)}
  </div>;
}

function Cut({ before, after, original, locateGaps, cavities, onCompared }: Props) {
  const frame = useMemo(() => cutFrame(before, after), [before, after]);
  const [entry, setEntry] = useState(() => frame ? String(clamp(cavities?.[0] ?? mm(frame.initial), frame.min, frame.max)) : "");
  const [measuring, setMeasuring] = useState(false);
  const [mode, setMode] = useState<Mode>("Both");
  const [view, setView] = useState(fit);
  const [search, setSearch] = useState<"idle" | "running" | "empty" | "failed">("idle");
  const [examples, setExamples] = useState<Gap[]>([]);
  const [selected, setSelected] = useState(0);
  const [focused, setFocused] = useState(false);
  const handle = useRef<number | null>(null);
  const both = useRef<HTMLButtonElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  useEffect(() => () => {
    if (handle.current !== null) cancelAnimationFrame(handle.current);
  }, []);
  if (!frame) return <p role="alert">These shapes can’t be compared at a shared height. Return to the 3D preview.</p>;
  const height = Number(entry);
  const valid = entry !== "" && Number.isFinite(height) && height >= frame.min && height <= frame.max;
  const range = frame.max - frame.min;
  const step = Math.min(0.1, range / 100);
  const marked = focused ? examples[selected] : undefined;
  const spot = view.zoom > 1 ? marked : undefined;
  function stop() {
    if (handle.current !== null) cancelAnimationFrame(handle.current);
    handle.current = null;
    setSearch("idle");
    setFocused(false);
  }
  // Reaching Fit can scroll a phone dialog below its sticky header.
  // Keep the whole section visible, including markers near the top.
  function revealCut() {
    both.current?.closest("dialog")?.scrollTo(0, 0);
  }
  function show(points: Gap[], index: number, shared: CutFrame) {
    const point = points[index];
    const zoom = clamp(Math.round(shared.span / 6), 2, 32);
    setView({ zoom, x: (point.x - shared.x) / shared.span, y: (point.y - shared.y) / shared.span });
    setEntry(String(point.height));
    setSelected(index);
    setFocused(true);
    if (points.length === 1 && document.activeElement === searchButton.current) both.current?.focus();
    setMode("Both");
    revealCut();
  }
  function find(shared: CutFrame) {
    setMeasuring(false);
    if (search === "running") { stop(); return; }
    if (examples.length) { show(examples, spot ? (selected + 1) % examples.length : selected, shared); return; }
    setSearch("running");
    const work = filledGaps(shared);
    const deadline = performance.now() + 10_000;
    function scan() {
      const end = performance.now() + 4;
      try {
        if (end > deadline) throw new Error("Search timed out");
        do {
          const next = work.next();
          if (next.done) {
            handle.current = null;
            setSearch(next.value.length ? "idle" : "empty");
            setExamples(next.value);
            if (next.value.length) show(next.value, 0, shared);
            return;
          }
        } while (performance.now() < end);
        handle.current = requestAnimationFrame(scan);
      } catch {
        handle.current = null;
        setSearch("failed");
      }
    }
    handle.current = requestAnimationFrame(scan);
  }
  const select = (value: number) => {
    stop();
    setEntry(String(clamp(mm(value), frame.min, frame.max)));
  };
  function changeView(requested: number, dx = 0, dy = 0) {
    stop();
    const zoom = clamp(requested, 1, 32);
    const limit = zoom === 1 ? 0 : 0.5;
    setView({ zoom, x: clamp(view.x + dx / zoom, -limit, limit), y: clamp(view.y + dy / zoom, -limit, limit) });
  }
  function focusAt(x: number, y: number) {
    stop();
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
        {valid ? <Drawing measuring={measuring} onCompared={onCompared} spot={marked} key={height} frame={frame} height={height} view={view} mode={mode} focusAt={focusAt} /> :
          <p role="alert" className="mb-5 grid aspect-square place-items-center rounded bg-background p-3">Enter a height from {mm(frame.min)} to {mm(frame.max)} mm.</p>}
      </div>
      <div className="min-w-0 space-y-2">
        {cavities && <div className="space-y-2">
          <p className="text-sm">{mode === "Both" ? <><span aria-hidden className="mr-1 inline-block size-3 rounded-sm bg-amber-400/70" />Shaded areas fill in.</>
            : mode === "Before" ? "Original outlines. Choose Both to see what fills in." : "Filled model outlines. Choose Both to see the change."}</p>
          {new Set(cavities).size > 1 && <SpaceCuts heights={[...new Set(cavities)]} current={height} show={h => {
            stop(); setMode("Both"); setView(fit); setEntry(String(h)); revealCut();
          }} />}
        </div>}
        {locateGaps && <div className="flex flex-wrap items-center gap-1">
          <button type="button" aria-pressed={measuring} className={button + " flex-auto"} onClick={() => {
            stop();
            if (!measuring) setMode("Both");
            setMeasuring(!measuring);
            revealCut();
          }}>Measure width</button>
          {!(spot && examples.length === 1) && <div className="flex flex-auto items-center gap-2">
            <span role="status" className={spot ? "text-xs" : "sr-only"}>
              {spot && `Spot ${selected+1} of ${examples.length}`}
            </span>
            <button type="button" ref={searchButton} className={button + " flex-1 border-accent"} onClick={() => find(frame)}>
              {search === "running" ? "Cancel search" : !examples.length ? "Find filled gaps"
                : spot ? "Next spot" : examples.length > 1 ? `Show spot ${selected+1}` : "Show filled gap"}
            </button>
          </div>}
          <p role="status" className="w-full text-xs text-neutral-200 empty:hidden">
            {search === "running" && "Comparing openings…"}
            {search === "empty" && "No example found in these cuts. Check important openings."}
            {search === "failed" && "Couldn’t check these cuts. Compare manually."}
          </p>
        </div>}
        <div role="group" aria-label="Show outlines" className="grid grid-cols-3 gap-1">
          {(["Both", "Before", "After"] as const).map(label =>
            <button key={label} type="button" ref={label === "Both" ? both : undefined}
              className={button} aria-pressed={mode === label} onClick={() => { if (search === "running") stop(); setMode(label); }}>
              {label}
              {label !== "Both" && <span aria-hidden className={`mx-auto mt-1 block w-10 border-b-2 ${label === "Before" ? (mode === "Before" ? "border-sky-200" : "border-dashed border-sky-200") : "border-amber-400"}`} />}
            </button>)}
        </div>
        <label className="flex items-center gap-2 text-xs">
          Height above original base (mm)
          <input type="number" step="any" value={entry} min={frame.min} max={frame.max} aria-invalid={!valid}
            onChange={e => { stop(); setEntry(e.target.value); }} className="min-h-10 w-24 shrink-0 rounded border border-border bg-background px-2 text-base" />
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
          <button type="button" className={button} onClick={() => { if (!marked) stop(); setView(fit); revealCut(); }}>Fit</button>
        </div>
        {view.zoom > 1 && <div className="grid grid-cols-4 gap-1">
          <button type="button" className={button} aria-label="Pan left" onClick={() => changeView(view.zoom, -0.25)}>←</button>
          <button type="button" className={button} aria-label="Pan up" onClick={() => changeView(view.zoom, 0, 0.25)}>↑</button>
          <button type="button" className={button} aria-label="Pan down" onClick={() => changeView(view.zoom, 0, -0.25)}>↓</button>
          <button type="button" className={button} aria-label="Pan right" onClick={() => changeView(view.zoom, 0.25)}>→</button>
        </div>}
        <p className="text-xs text-neutral-300">{!measuring && "Tap an outline to zoom in. "}Check printed layers in your slicer.</p>
      </div>
    </div>
  </>;
}

type DrawingProps = { measuring: boolean; onCompared?: () => void; spot?: Gap; frame: CutFrame; height: number; view: View; mode: Mode; focusAt: (x: number, y: number) => void };
type Pair = { before: SectionBuffer; after: SectionBuffer };
const pixels = 800;

function Drawing({ measuring, onCompared, spot, frame, height, view, mode, focusAt }: DrawingProps) {
  const [point, setPoint] = useState<Probe>({ x: "", y: "" });
  if (!measuring && (point.x || point.y)) setPoint({ x: "", y: "" });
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
      <Traces measuring={measuring} point={point} place={setPoint} onCompared={onCompared} spot={spot} key={[spot?.axis, mode, view.zoom, view.x, view.y].join("/")} frame={frame} height={height} view={view} mode={mode} focusAt={focusAt} pair={result} /> :
      <div className="pb-5"><p role="status" className="grid aspect-square place-items-center p-3">{result ?? "Comparing…"}</p></div>}
  </div>;
}

// Check the finished drawing. A long, hairline void may have a large area
// but be obscured by the outlines. Require an unbroken 5 CSS pixel square
// of the fill itself at the current zoom (at most one 800 × 800 read).
function visibleFill(ctx: CanvasRenderingContext2D) {
  const width = ctx.canvas.getBoundingClientRect().width;
  if (!width) return false;
  const size = Math.ceil(5 * pixels / width);
  const { data } = ctx.getImageData(0, 0, pixels, pixels);
  const rows = new Uint16Array(pixels);
  for (let y = 0; y < pixels; y++) {
    let run = 0;
    for (let x = 0; x < pixels; x++) {
      const offset = 4 * (y * pixels + x);
      const filled = data[offset] === 187 && data[offset + 1] === 129 &&
        data[offset + 2] === 50 && data[offset + 3] === 255;
      rows[x] = filled ? rows[x] + 1 : 0;
      run = rows[x] >= size ? run + 1 : 0;
      if (run >= size) return true;
    }
  }
  return false;
}

function Traces({ measuring, point, place, onCompared, spot, frame, height, view, mode, pair, focusAt }: DrawingProps & { point: Probe; place: (p: Probe) => void; pair: Pair }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState("Drawing…");
  const [outside, setOutside] = useState(false);
  const [shaded, setShaded] = useState(false);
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
    const fill = !!onCompared && mode === "Both";
    let shading = fill ? addedSpans(pair, x, y, pixels) : null;
    let spans: number[] | null = null;
    let span = 0;
    function draw() {
      if (!ctx) { setStatus("Drawing unavailable."); return; }
      const end = performance.now() + 4;
      try {
        while (shading) {
          const next = shading.next();
          if (next.done) {
            spans = next.value;
            shading = null;
          }
          if (performance.now() >= end) { handle = requestAnimationFrame(draw); return; }
        }
        if (spans) {
          ctx.fillStyle = "#bb8132";
          while (span < spans.length) {
            const width = spans[span+2];
            ctx.fillRect(spans[span], spans[span+1], width, 1);
            span += 3;
            if (span % 768 === 0 && performance.now() >= end) { handle = requestAnimationFrame(draw); return; }
          }
        }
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
        if (spot && view.zoom === 1) {
          // A locator in the full cut, not an estimate of the opening size.
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(x(spot.x), y(spot.y), 24, 0, Math.PI * 2);
          ctx.strokeStyle = "#101722";
          ctx.lineWidth = 10;
          ctx.stroke();
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 5;
          ctx.stroke();
        } else if (spot) {
          // Only highlight the measured interval. Other outlines in the same
          // cut may belong to different cavities or separate openings.
          ctx.save();
          ctx.translate(x(spot.x), y(spot.y));
          if (spot.axis === 1) ctx.rotate(Math.PI / 2);
          const half = (spot.right - spot.left) * scale / 2;
          ctx.fillStyle = "rgba(255,255,255,0.22)";
          ctx.fillRect(-half,-10,2*half,20);
          ctx.fillStyle = "#fff";
          for (const end of [-half,half]) ctx.fillRect(end - 1.5,-13,3,26);
          ctx.restore();
          ctx.setLineDash([]);
          ctx.fillStyle = "#fff";
          ctx.strokeStyle = "#101722";
          ctx.lineWidth = 5;
          ctx.beginPath();
          ctx.arc(x(spot.x), y(spot.y), 8, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        setOutside(!spot && !inView && layers.some(({ cut }) => cut.count > 0));
        setStatus("");
        if (fill && inView && span && visibleFill(ctx)) {
          setShaded(true);
          onCompared();
        }
      } catch { setStatus("Drawing unavailable."); }
    }
    handle = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(handle);
  }, [frame, pair, view, mode, scale, spot, onCompared]);
  const missing = [!pair.before.count && "Before", !pair.after.count && "After"].filter(Boolean).join(" and ");
  const uncertain = pair.before.contacts > 0 || pair.after.contacts > 0;
  return <>
    <canvas ref={canvas} width={pixels} height={pixels} className={status ? "invisible block w-full" : "block w-full cursor-zoom-in"}
      onClick={event => {
        if (measuring) return;
        const rect = event.currentTarget.getBoundingClientRect();
        focusAt((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
      }}
      role="img" aria-label={`${mode} at ${mm(height)} mm above original base.${mode === "Both" ? " Before dashed, After solid." : ""}`} />
    {status ? <div className="h-5"><p role="status" className="absolute inset-0 grid place-items-center">{status}</p></div> : <>
      <div aria-hidden className="flex h-5 items-center gap-2 text-xs">
        <span className="shrink-0 border-b-2" style={{ width: bar * scale / pixels * 100 + "%" }} />
        {mm(bar)} mm · {view.zoom}×
      </div>
      {measuring && <CutWidth point={point} place={place} pair={pair} mode={mode} height={height}
        centerX={frame.x + view.x * frame.span} centerY={frame.y + view.y * frame.span}
        extent={pixels / scale} />}
      {spot && <p role="status" className="px-2 pb-2 text-sm font-medium">
        {view.zoom === 1 ? "Look inside the ring." : mode === "Both" ? "This gap filled in at the dot." : mode === "Before" ? "Before · Air at the dot." : "After · Material at the dot."}
        <span className="sr-only"> Height {height} mm above the original base.</span>
      </p>}
      {outside && !measuring && <p role="status" className="pointer-events-none absolute inset-0 grid place-items-center p-3 text-center text-sm">
        Outlines outside this view. Pan or choose Fit.
      </p>}
      {onCompared && mode === "Both" && !uncertain && !missing && <p role="status" className={shaded ? "sr-only" : "text-xs text-amber-200"}>
        {shaded ? "Added material is shaded at this height." : "No clear fill in this view. Try another height or zoom in."}
      </p>}
      {!measuring && <p role="status" className={missing || uncertain ? "px-2 pb-1 text-xs text-amber-200" : "sr-only"}>
        {missing ? `No outline at this height for ${missing}. ` : "Both shapes cross this height. "}
        {uncertain && "This cut touches an edge. Try a nearby height."}
      </p>}
    </>}
  </>;
}
