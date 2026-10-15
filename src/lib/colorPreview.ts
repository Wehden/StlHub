/** Split evaluated OpenSCAD CSG into independently renderable colored solids.
 * OpenSCAD resolves modules, loops, named colors and transforms before this step.
 * We only split unions/groups/transforms: splitting a boolean or hull could
 * change the shape. Such operations must have a single enclosing color.
 */
export type Rgba = [number, number, number, number];
export const PREVIEW_COLOR: Rgba = [66 / 255, 113 / 255, 174 / 255, 1];
type Node = { call: string; children: Node[] | null };

function parseCsg(source: string): Node[] {
  let i = 0;
  function nodes(nested = false): Node[] {
    const result: Node[] = [];
    while (i < source.length) {
      while (/\s/.test(source[i] ?? '') && i < source.length) i++;
      if (source[i] === '}') {
        if (!nested) throw new Error('Unexpected CSG closing brace');
        i++;
        return result;
      }
      if (i === source.length) break;
      const start = i;
      let quoted = false;
      let depth = 0;
      for (; i < source.length; i++) {
        const char = source[i];
        if (quoted && char === '\\') { i++; continue; }
        if (char === '"') quoted = !quoted;
        if (quoted) continue;
        if (char === '(') depth++;
        if (char === ')') depth--;
        if (depth === 0 && (char === '{' || char === ';')) break;
      }
      if (i === source.length) throw new Error('Incomplete CSG statement');
      const call = source.slice(start, i).trim();
      const block = source[i++] === '{';
      result.push({ call, children: block ? nodes(true) : null });
    }
    if (nested) throw new Error('Incomplete CSG block');
    return result;
  }
  return nodes();
}

function serialize(node: Node): string {
  return node.children === null ? `${node.call};` : `${node.call}{${node.children.map(serialize).join('\n')}}`;
}

export function splitColorPreview(csg: string): { color: Rgba; scad: string }[] {
  const groups = new Map<string, { color: Rgba; scad: string }>();
  function visit(node: Node, transforms: string[]) {
    const name = node.call.match(/^(\w+)\(/)?.[1];
    if (name === 'group' || name === 'union' || name === 'multmatrix') {
      for (const child of node.children ?? []) {
        visit(child, name === 'multmatrix' ? [...transforms, node.call] : transforms);
      }
      return;
    }
    let color = PREVIEW_COLOR;
    if (name === 'color') {
      const match = node.call.match(/^color\(\s*(\[[^\]]+\])\s*\)$/);
      if (!match) throw new Error('Unsupported CSG color');
      const values: unknown = JSON.parse(match[1]);
      if (!Array.isArray(values) || values.length !== 4 || !values.every(v => typeof v === 'number' && Number.isFinite(v))) {
        throw new Error('Invalid CSG color');
      }
      // color() without a value is emitted as [-1,-1,-1,1].
      color = values[0] < 0 ? PREVIEW_COLOR : values.map(v => Math.max(0, Math.min(1, v))) as Rgba;
    } else if (/\bcolor\(/.test(serialize(node))) {
      throw new Error('Colors inside a boolean or hull need an enclosing color');
    }
    let scad = serialize(node);
    for (const transform of transforms.toReversed()) scad = `${transform}{${scad}}`;
    const key = JSON.stringify(color);
    const group = groups.get(key);
    if (group) group.scad += `\n${scad}`;
    else groups.set(key, { color, scad });
  }
  for (const node of parseCsg(csg)) visit(node, []);
  if (groups.size > 32) throw new Error('Too many preview colors');
  return [...groups.values()];
}
