// Only the bounded, fixed-profile result of the local slicer is accepted.
// Motion commands never reach the browser. Positions are integer bed units.
export const layerProfile = "prusa-2.5-classic-v1";
export const layerConfig = "74f0dc8e8dfd36084852a0c59486af0a41bb741e09acf3e542d9dc4b0bc4083c";
export const maxPathBytes = 11_002_052;
export const layerHeight = 0.2;
export const recordBytes = 11;
export type LayerHint = { layer: number; x: number; y: number };
export type LayerSummary = { sampled: number; ambiguous: number; issues: LayerHint[] };
export type LayerPaths = { summary: LayerSummary; view: DataView; offsets: Uint32Array; highest: number };

export function readLayerPaths(data: Uint8Array, digest: string): LayerPaths {
  const invalid = () => new Error("Could not verify the layer preview.");
  if (data.byteLength < 16 || data.byteLength > maxPathBytes) throw invalid();
  const full = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const start = full.getUint32(0, true) + 4;
  const size = data.byteLength - start;
  if (start > 2052 || size < recordBytes || size > 11_000_000 || size % recordBytes) throw invalid();
  const header = JSON.parse(new TextDecoder().decode(data.subarray(4, start)));
  if (header?.profile !== layerProfile || header.config !== layerConfig ||
      !/^[a-f0-9]{64}$/.test(digest) || digest !== header.sha256) throw invalid();
  const { sampled, ambiguous, issues } = header;
  if (!Number.isInteger(sampled) || sampled < 0 || sampled > 20 ||
      !Number.isInteger(ambiguous) || ambiguous < 0 || ambiguous > sampled ||
      !Array.isArray(issues) || issues.length > Math.min(3, sampled - ambiguous)) throw invalid();
  const bed = (v: number) => Number.isFinite(v) && v >= 0 && v <= 256;
  const hints = new Set<number>();
  for (const hint of issues) {
    if (!Number.isInteger(hint?.layer) || hint.layer < 1 || hint.layer > 1280 || !bed(hint.x) || !bed(hint.y)) throw invalid();
    if (hints.has(hint.layer)) throw invalid();
    hints.add(hint.layer);
  }
  const view = new DataView(data.buffer, data.byteOffset + start, size);
  const offsets = new Uint32Array(1282);
  let highest = 0;
  for (let i = 0; i < size; i += recordBytes) {
    const layer = view.getUint16(i, true), role = view.getUint8(i + 2);
    if (!layer || layer < highest || layer > 1280 || role < 1 || role > 3) throw invalid();
    while (highest < layer) offsets[++highest] = i;
    if (i - offsets[layer] >= 50_000 * recordBytes) throw invalid();
    for (let j = 3; j < recordBytes; j += 2) if (view.getUint16(i + j, true) > 51200) throw invalid();
  }
  offsets.fill(size, highest + 1);
  return { view, highest, offsets, summary: { sampled, ambiguous, issues } };
}

// The intended grid includes missing paths at the top. A slicer can use
// the last partial layer, but cannot place a hint outside the STL.
export function checkedGrid(paths: LayerPaths, width: number, depth: number, height: number) {
  if (![width, depth, height].every(n => Number.isFinite(n) && n >= 0.2 && n <= 250))
    throw new Error("Unsupported dimensions.");
  const n = Math.round(height / layerHeight);
  // Match the worker's stratified midpoint grid, including physical layers with no paths.
  const samples = Math.min(20, n);
  const sampled = new Set(Array.from({ length: samples }, (_, i) =>
    1 + Math.floor((2 * i + 1) * n / (2 * samples))));
  if (paths.summary.sampled !== samples || paths.highest > Math.ceil(height / layerHeight) ||
    paths.summary.issues.some(p => !sampled.has(p.layer) || Math.abs(p.x - 128) > width / 2 + 0.001 ||
      Math.abs(p.y - 128) > depth / 2 + 0.001)) throw new Error("Mismatched preview.");
  return Math.max(n, paths.highest);
}
