import { NextResponse, type NextRequest } from "next/server";
import { authState, isAuthorized } from "@/lib/auth";

/**
 * Gate every page and API route behind HTTP Basic, when it is configured.
 * See src/lib/auth.ts for why, and for what "configured" means.
 *
 * `proxy` is Next 16's name for what used to be `middleware`
 * (node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md).
 *
 * NOTE: the presence of this file makes Next buffer request bodies, capped by
 * `experimental.proxyClientMaxBodySize` — default 10MB, TRUNCATED SILENTLY beyond
 * it. Image uploads go to 16MB, so next.config.ts raises the cap. Keep the two in
 * step.
 */
export function proxy(request: NextRequest) {
  const state = authState();
  if (state === "disabled") return NextResponse.next();

  if (state === "misconfigured") {
    return new NextResponse(
      "Authentication is half-configured: set both STLHUB_AUTH_USER and STLHUB_AUTH_PASSWORD.",
      { status: 503 }
    );
  }

  if (isAuthorized(request.headers.get("authorization"))) return NextResponse.next();

  return new NextResponse("Authentication required.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="STL.Hub", charset="UTF-8"' },
  });
}

export const config = {
  matcher: [
    // Everything except:
    //  - /api/health: the kubelet's probes carry no credentials, and a 401 there
    //    would take the pod out of service. The route redacts its own config dump
    //    for callers who are not logged in.
    //  - build assets and the favicon: nothing in them is private, and the login
    //    prompt must not be what blocks a stylesheet.
    "/((?!api/health$|api/internal/release$|_next/static|_next/image|favicon.ico).*)",
  ],
};
