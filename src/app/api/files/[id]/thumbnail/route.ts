import fs from "node:fs";
import { NextResponse } from "next/server";
import { getGeneration } from "@/lib/queries";
import { thumbnailPath } from "@/lib/storage";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const generation = getGeneration(id);
  if (!generation || !generation.has_thumbnail) {
    return NextResponse.json({ error: "Thumbnail not found" }, { status: 404 });
  }
  const filePath = thumbnailPath(id);
  if (!fs.existsSync(filePath)) {
    return NextResponse.json({ error: "Thumbnail file missing on disk" }, { status: 404 });
  }
  const data = fs.readFileSync(filePath);
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
