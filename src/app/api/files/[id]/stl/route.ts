import { requestIdentity, authenticationRequired, privateJson, PRIVATE_HEADERS } from "@/lib/identity";
import fs from "node:fs";
import { NextResponse } from "next/server";
import { getOwnedGeneration } from "@/lib/queries";
import { stlPath } from "@/lib/storage";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const generation = getOwnedGeneration(id, identity);
  if (!generation || !generation.has_stl) {
    return privateJson({ error: "STL not found" }, { status: 404 });
  }
  const filePath = stlPath(id);
  if (!fs.existsSync(filePath)) {
    return privateJson({ error: "STL file missing on disk" }, { status: 404 });
  }
  const data = fs.readFileSync(filePath);
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": "model/stl",
      "Content-Disposition": `attachment; filename="${id}.stl"`,
      ...PRIVATE_HEADERS,
    },
  });
}
