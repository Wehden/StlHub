import { useEffect, useMemo, useRef, useState } from "react";
import type { SectionBuffer } from "@/lib/stlSection";
import { sectionWidth } from "@/lib/sectionWidth";

export type Probe = { x: string; y: string };
type Props = {
  pair: { before: SectionBuffer; after: SectionBuffer };
  height: number;
  centerX: number;
  centerY: number;
  extent: number;
  mode: "Both" | "Before" | "After";
  point: Probe;
  place: (point: Probe) => void;
};

function length(span: { left: number; right: number }) {
  const distance = span.right - span.left;
  return distance < .01 ? "<0.01" : distance.toFixed(2);
}

// Keep the probe at the original tap. Only shorten the displayed fields and
// spoken coordinates. Moving focus or pressing Enter does not move the point.
function coordinate(value: number) {
  return Number(value.toFixed(3)).toString();
}

export function CutWidth({ pair, height, centerX, centerY, extent, mode, point, place }: Props) {
  const plot = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<keyof Probe | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(plot.current!);
    return () => observer.disconnect();
  }, []);
  const x = Number(point.x), y = Number(point.y);
  const complete = !!point.x && !!point.y && Number.isFinite(x) && Number.isFinite(y);
  const contact = pair.before.contacts > 0 || pair.after.contacts > 0;
  const scale = width / extent;
  const px = (n: number) => width / 2 + (n - centerX) * scale;
  const row = width / 2 - (y - centerY) * scale;
  const result = useMemo(() => complete && scale > 0 ? sectionWidth(pair, x, y, 3 / scale) : null,
    [complete, scale, pair, x, y]);
  const clipped = row < 8 || row > width - 8 || px(x) < 0 || px(x) > width ||
    (result && (px(Math.min(result.before.left, result.after.left)) < 0 ||
      px(Math.max(result.before.right, result.after.right)) > width));

  return <>
    <div ref={plot} className="absolute inset-x-0 top-0 aspect-square cursor-crosshair overflow-hidden" aria-hidden
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        place({
          x: String(centerX + ((event.clientX - rect.left) / rect.width - .5) * extent),
          y: String(centerY - ((event.clientY - rect.top) / rect.height - .5) * extent),
        });
      }}>
      {complete && !clipped && <svg width="100%" height="100%">
        {result && (["Before", "After"] as const).map(label => {
          if (mode !== "Both" && mode !== label) return null;
          const before = label === "Before";
          const interval = before ? result.before : result.after;
          const a = px(interval.left), b = px(interval.right);
          // Offset the two rulers and return each tick to its true contour.
          const line = row + (before ? -6 : 6);
          return <g key={label} fill="none" stroke={before ? "#bae6fd" : "#fbbf24"} strokeWidth="2">
            <path d={`M${a} ${row} V${line} H${b} V${row}`} stroke="#101722" strokeWidth="4"/>
            <path d={`M${a} ${row} V${line} M${b} ${row} V${line}`} />
            <line x1={a} y1={line} x2={b} y2={line} strokeDasharray={before ? "5 3" : undefined} />
          </g>;
        })}
        <circle cx={px(x)} cy={row} r="3" fill="white" stroke="#101722" strokeWidth="1.5" />
      </svg>}
    </div>
    <div className="space-y-1 p-2" role="group" aria-label="Horizontal width">
      <p role="status" className="text-sm">
        {contact ? "Can’t match edges at this cut. Try another height." :
          !complete ? "Tap between outlines or enter X and Y (mm)." : clipped ? "Pan or zoom out to see the marks." :
          !result ? "Can’t match these edges. Try nearby or zoom in." :
          <><span className="text-sky-200">Before {length(result.before)} mm</span>
            {" · "}<span className="text-amber-300">After {length(result.after)} mm</span>
            <span className="block text-xs text-neutral-300">Horizontal width. Check other heights.</span></>}
        {complete && <span className="sr-only"> Height {coordinate(height)} mm, Y {coordinate(y)} mm.</span>}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {(["x","y"] as const).map(axis => <label key={axis} className="flex items-center gap-1 text-xs">
          {axis.toUpperCase()}
          <input type="number" step="any" aria-label={`Probe ${axis.toUpperCase()} (mm)`} value={editing === axis || !point[axis] ? point[axis] : coordinate(Number(point[axis]))}
            onBlur={() => setEditing(null)}
            className="min-h-11 min-w-0 w-full rounded border border-border bg-background px-1 text-base"
            onChange={e => { setEditing(axis); place({ ...point, [axis]: e.target.value }); }}
            onKeyDown={e => {
              if (e.key === "Enter") {
                e.preventDefault();
                setEditing(null);
                plot.current?.closest("dialog")?.scrollTo(0, 0);
              }
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                const next = Number(point[axis]) + (e.key === "ArrowUp" ? .1 : -.1);
                place({ ...point, [axis]: String(Number(next.toPrecision(12))) });
              }
            }} />
        </label>)}
      </div>
    </div>
  </>;
}
