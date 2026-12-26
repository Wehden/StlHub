export const STL_TRIANGLE_LIMIT = 1_000_000;

// Shared by import and display. ASCII permits mixed case, arbitrary whitespace
// between tokens and solid names that can themselves contain STL keywords.
export function readAsciiStl(text: string, face?: (values: number[]) => void) {
  // Consume the complete ASCII grammar rather than accepting a renamed file
  // or a partially valid mesh whose trailing triangles would be ignored.
  const headerEnd = text.indexOf("\n");
  const footerStart = text.lastIndexOf("\n");
  if (headerEnd < 0 || footerStart <= headerEnd ||
      !/^solid(?:[ \t].*)?$/i.test(text.slice(0, headerEnd).trimEnd()) ||
      !/^endsolid(?:[ \t].*)?$/i.test(text.slice(footerStart + 1)))
    throw new Error("Invalid or truncated STL file");
  // Decimal digits follow a mandatory dot, so adjacent digit quantifiers
  // cannot repeatedly repartition a malformed long integer token.
  const number = "[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?";
  const vector = `(${number})\\s+(${number})\\s+(${number})`;
  const facet = new RegExp(`\\s*facet\\s+normal\\s+${vector}\\s+outer\\s+loop\\s+vertex\\s+${vector}\\s+vertex\\s+${vector}\\s+vertex\\s+${vector}\\s+endloop\\s+endfacet`, "iy");
  const body = text.slice(headerEnd + 1, footerStart);
  let position = 0, count = 0;
  while (position < body.length) {
    facet.lastIndex = position;
    const match = facet.exec(body);
    if (!match) {
      if (!body.slice(position).trim()) break;
      throw new Error("Invalid ASCII STL triangle");
    }
    const values = match.slice(1).map(Number);
    if (values.some(value => !Number.isFinite(Math.fround(value))))
      throw new Error("STL contains non-finite coordinates or normals");
    face?.(values);
    position = facet.lastIndex;
    if (++count > STL_TRIANGLE_LIMIT) throw new Error("STL exceeds 1,000,000 triangles");
  }
  if (!count) throw new Error("STL contains no triangles");
  return count;
}

// STLLoader assumes lowercase ASCII and interprets other prefixes as a binary
// face count. Convert only the display copy. Hash and download the source.
export function viewerStl(data: ArrayBuffer): ArrayBuffer {
  if (data.byteLength >= 84 && data.byteLength === 84 + 50 * new DataView(data).getUint32(80, true))
    return data;
  const text = new TextDecoder().decode(data).trim();
  const faces = readAsciiStl(text);
  const display = new ArrayBuffer(84 + 50 * faces);
  const view = new DataView(display);
  view.setUint32(80, faces, true);
  let offset = 84;
  readAsciiStl(text, values => {
    for (const value of values) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
    offset += 2;
  });
  return display;
}
