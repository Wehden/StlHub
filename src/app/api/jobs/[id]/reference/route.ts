import { requestIdentity, authenticationRequired, privateJson, PRIVATE_HEADERS } from "@/lib/identity";
import fs from "node:fs";
import { NextResponse } from "next/server";
import { getOwnedJob } from "@/lib/queries";
import { referencePath } from "@/lib/storage";

export const runtime = "nodejs";

/**
 * The image a reconstruction was built from.
 *
 * Worth serving rather than discarding: on the generated path this is the only
 * record of what TRELLIS actually saw, which is the difference between "the
 * reconstruction is wrong" and "the reference image was wrong" — usually the
 * latter, and only visible if you can look at it.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  const { id } = await params;
  if (!getOwnedJob(id, identity)) {
    return privateJson({ error: "Job not found" }, { status: 404 });
  }

  const filePath = referencePath(id);
  if (!fs.existsSync(filePath)) {
    return privateJson({ error: "No reference image stored for this job" }, { status: 404 });
  }

  const data = fs.readFileSync(filePath);
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": "image/png",
      ...PRIVATE_HEADERS,
    },
  });
}
