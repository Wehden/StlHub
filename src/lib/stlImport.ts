/** Import validates structure only; topology defects are left for mesh tools. */
export const STL_IMPORT_LIMIT = 64 * 1024 * 1024;
export const STL_TRIANGLE_LIMIT = 1_000_000;

export async function readStlUpload(request: Request): Promise<Buffer> {
  if (Number(request.headers.get("content-length")) > STL_IMPORT_LIMIT)
    throw new Error("STL must be 64 MiB or smaller");
  if (!request.body) throw new Error("Choose an STL file");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > STL_IMPORT_LIMIT) {
        await reader.cancel();
        throw new Error("STL must be 64 MiB or smaller");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}

export function validateStl(bytes: Buffer): number {
  if (!bytes.length || bytes.length > STL_IMPORT_LIMIT) throw new Error("STL must be between 1 byte and 64 MiB");
  if (bytes.length >= 84) {
    const count = bytes.readUInt32LE(80);
    if (84 + count * 50 === bytes.length) {
      if (!count || count > STL_TRIANGLE_LIMIT) throw new Error("STL must contain 1 to 1,000,000 triangles");
      for (let face = 0; face < count; face++) {
        for (let j = 0; j < 12; j++) {
          if (!Number.isFinite(bytes.readFloatLE(84 + face * 50 + j * 4)))
            throw new Error("STL contains non-finite coordinates or normals");
        }
      }
      return count;
    }
  }
  const text = bytes.toString("utf8").trim();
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
    if (match.slice(1).some(value => !Number.isFinite(Math.fround(Number(value)))))
      throw new Error("STL contains non-finite coordinates or normals");
    position = facet.lastIndex;
    if (++count > STL_TRIANGLE_LIMIT) throw new Error("STL exceeds 1,000,000 triangles");
  }
  if (!count) throw new Error("STL contains no triangles");
  return count;
}
