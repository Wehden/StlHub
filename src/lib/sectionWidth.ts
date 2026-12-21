import { pickSpan, probeSection, rulerAvailable, type SectionBuffer } from "./stlSection";

type Interval = { left: number; right: number };
type Pair = { before: SectionBuffer; after: SectionBuffer };

// In a closed section crossing parity alternates. Use it only to veto
// comparisons. A merged interval could otherwise span an entire filled hole.
function interval(section: SectionBuffer, x: number, y: number, margin: number) {
  if (section.contacts || section.count > 20_000) return null;
  // A horizontal span can be long while the point lies just above the lip
  // of a hole. Check the same screen margin against every nearby segment.
  const s = section.segments;
  for (let i = 0; i < section.count * 4; i += 4) {
    const ax = s[i], ay = s[i + 1], bx = s[i + 2], by = s[i + 3];
    if (Math.min(ay, by) > y + margin || Math.max(ay, by) < y - margin ||
        Math.min(ax, bx) > x + margin || Math.max(ax, bx) < x - margin) continue;
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    if (!(Math.hypot(ax + t * dx - x, ay + t * dy - y) > margin)) return null;
  }
  const hits = probeSection(section, y);
  if (!rulerAvailable(hits, section.contacts) || hits.total % 2) return null;
  const xs = hits.positions;
  const picked = pickSpan(xs, x, margin);
  if (!picked) return null;
  const [i, j] = picked;
  // The next interval of the same parity starts across the neighboring
  // contour pair. This works when unrelated hollow shells vanish elsewhere.
  return {
    left: xs[i], right: xs[j], parity: i % 2,
    previous: xs[i - 1] ?? -Infinity, next: xs[j + 1] ?? Infinity,
  };
}

// A horizontal distance at one registered point, never a diameter or fit test.
export function sectionWidth(pair: Pair, x: number, y: number, margin: number):
  { before: Interval; after: Interval } | null {
  if (![x, y, margin].every(Number.isFinite) || margin < 0) return null;
  const a = interval(pair.before, x, y, margin);
  const b = interval(pair.after, x, y, margin);
  if (!a || !b || a.parity !== b.parity ||
      a.left <= b.previous || a.right >= b.next ||
      b.left <= a.previous || b.right >= a.next) return null;
  return { before: a, after: b };
}
