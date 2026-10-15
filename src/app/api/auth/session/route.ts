import { requestIdentity, authenticationRequired, PRIVATE_HEADERS } from "@/lib/identity";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  if (!requestIdentity(request)) return authenticationRequired();
  return new Response(null, { status: 204, headers: PRIVATE_HEADERS });
}
