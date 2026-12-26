import { readAsciiStl, STL_TRIANGLE_LIMIT } from "./stlAscii";
export { STL_TRIANGLE_LIMIT };

/** Import validates structure only; topology defects are left for mesh tools. */
export const STL_IMPORT_LIMIT = 64 * 1024 * 1024;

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
  return readAsciiStl(bytes.toString("utf8").trim());
}
