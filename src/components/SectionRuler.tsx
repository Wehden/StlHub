import { useEffect, useRef, useState } from "react";
import { pickSpan } from "@/lib/stlSection";

type Ends = [number | null, number | null];

export function SectionRuler({ positions, axis, start, scale, row }: {
  positions: number[];
  axis: string;
  start: number;
  scale: number;
  row: number;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(overlay.current!);
    return () => observer.disconnect();
  }, []);
  const [[a, b], setEnds] = useState<Ends>([null, null]);
  const [missed, setMissed] = useState(false);
  const x = (i: number) => start + positions[i] * scale;
  // Keep the full 44px hit area inside the plot even at the upper/lower
  // margin. The line and marks stay at their true measured coordinates.
  const y = row * width * 0.6 / 100;
  const edge = width * 0.6;
  const distance = a !== null && b !== null ? Math.abs(positions[b] - positions[a]) : null;

  function choose(index: 0 | 1, value: string) {
    const next: Ends = [a, b];
    next[index] = value === "" ? null : Number(value);
    setMissed(false);
    setEnds(next);
  }

  return <>
    <div ref={overlay} className="pointer-events-none absolute inset-x-0 top-0 aspect-[5/3] overflow-hidden">
      <div aria-hidden="true" className="pointer-events-auto absolute inset-x-0 h-11 -translate-y-1/2 cursor-crosshair"
        style={{ top: `clamp(22px, ${row}%, 100% - 22px)` }}
        onClick={event => {
          const box = event.currentTarget.getBoundingClientRect();
          const unit = 1200 / box.width;
          const span = pickSpan(positions, ((event.clientX - box.left) * unit - start) / scale, 3 * unit / scale);
          setEnds(span ?? [null, null]);
          setMissed(!span);
        }} />
      <svg aria-hidden="true" className="pointer-events-none absolute h-11 w-full -translate-y-1/2"
        style={{ top: row + "%" }} viewBox="0 0 1200 44" preserveAspectRatio="none">
          {a !== null && b !== null && <line x1={x(a)} x2={x(b)} y1="22" y2="22"
            stroke="white" strokeWidth={3} vectorEffect="non-scaling-stroke" />}
          {a !== null && <line x1={x(a)} x2={x(a)} y1={y < 16 ? 32 : 7} y2="22" stroke="#fcd34d" strokeWidth={4} vectorEffect="non-scaling-stroke" />}
          {b !== null && <line x1={x(b)} x2={x(b)} y1="22" y2={edge - y < 16 ? 12 : 37} stroke="#fcd34d" strokeWidth={4} vectorEffect="non-scaling-stroke" />}
      </svg>
    </div>
    <div className="space-y-2 text-sm" role="group" aria-label="Measure between crossings">
      <p role="status" className="min-h-10 text-amber-100">
        {distance !== null ? <><strong>{distance < 0.01 ? "<0.01" : distance.toFixed(2)} mm</strong> between marks
          {width > 0 && distance * scale * width / 1200 < 4 && <span className="block text-xs">Marks overlap at this scale.</span>}</>
          : missed ? "Tap farther from the edges or choose two crossings."
          : a !== null || b !== null ? "Choose the other crossing."
          : "Tap between outlines on the dashed line or choose two marks."}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {([0,1] as const).map(index => <label key={index} className="min-w-0">
          {index === 0 ? "From" : "To"} · {axis} (mm)
          <select value={(index === 0 ? a : b) ?? ""} onChange={e => choose(index, e.target.value)}
            className="block min-h-11 w-full rounded border border-border bg-background px-1">
            <option value="">Choose</option>
            {positions.map((point, i) => <option key={i} value={i} disabled={i === (index === 0 ? b : a)}>
              {i + 1} · {Number(point.toPrecision(8))}
            </option>)}
          </select>
        </label>)}
      </div>
    </div>
  </>;
}
