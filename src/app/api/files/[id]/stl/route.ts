import fs from "node:fs";
import { NextResponse } from "next/server";
import { getGeneration } from "@/lib/queries";
import { stlPath } from "@/lib/storage";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const generation = getGeneration(id);
  if (!generation || !generation.has_stl) {
    return NextResponse.json({ error: "STL not found" }, { status: 404 });
  }
  const filePath = stlPath(id);
  if (!fs.existsSync(filePath)) {
    return NextResponse.json({ error: "STL file missing on disk" }, { status: 404 });
  }
  const data = fs.readFileSync(filePath);
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": "model/stl",
      "Content-Disposition": `attachment; filename="${id}.stl"`,
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
