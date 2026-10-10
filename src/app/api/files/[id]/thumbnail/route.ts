import { requestIdentity, authenticationRequired, privateJson, PRIVATE_HEADERS } from "@/lib/identity";
import fs from "node:fs";
import { NextResponse } from "next/server";
import { getOwnedGeneration } from "@/lib/queries";
import { thumbnailPath } from "@/lib/storage";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  const generation = getOwnedGeneration(id, identity);
  if (!generation || !generation.has_thumbnail) {
    return privateJson({ error: "Thumbnail not found" }, { status: 404 });
  }
  const filePath = thumbnailPath(id);
  if (!fs.existsSync(filePath)) {
    return privateJson({ error: "Thumbnail file missing on disk" }, { status: 404 });
  }
  const data = fs.readFileSync(filePath);
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": "image/png",
      ...PRIVATE_HEADERS,
    },
  });
}
