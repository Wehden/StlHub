export const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie, Authorization, X-Laminarauth-Identity",
};

// The ingress strips caller-supplied headers and replaces them after ForwardAuth.
// NetworkPolicy restricts the origin to that ingress; these are not signed tokens.
export function requestIdentity(request: Pick<Request, "headers">): string | null {
  const identity = request.headers.get("X-Laminarauth-Identity");
  if (request.headers.get("X-Laminarauth-Identity-Kind") !== "email"
      || request.headers.get("X-Laminarauth-Route") !== "stlhub-main"
      || !identity || identity.length > 254
      || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(identity)) {
    return null;
  }
  const [local, domain] = identity.split("@");
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")
      || !domain.includes(".") || domain.split(".").some((label) =>
        !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))) return null;
  return identity;
}

export function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(PRIVATE_HEADERS)) headers.set(name, value);
  return Response.json(body, { ...init, headers });
}

export function authenticationRequired(): Response {
  return privateJson({ error: "Sign in to access your models." }, { status: 401 });
}

// Fixed allowlist rather than a role column: there is no user table, and the
// set of admins changes rarely enough that a redeploy to edit it is fine.
export function isAdminIdentity(identity: string): boolean {
  const allowlist = (process.env.ADMIN_IDENTITIES ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  return allowlist.includes(identity.toLowerCase());
}

export function adminRequired(request: Request): { identity: string } | Response {
  const identity = requestIdentity(request);
  if (!identity) return authenticationRequired();
  if (!isAdminIdentity(identity)) {
    return privateJson({ error: "Admin access required." }, { status: 403 });
  }
  return { identity };
}
