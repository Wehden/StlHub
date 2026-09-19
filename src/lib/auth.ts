import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Optional HTTP Basic authentication for the whole app.
 *
 * Nothing else in STL.Hub authenticates anyone: whoever can reach it can list and
 * delete every model and spend the server's OpenRouter/OpenAI credit and the
 * shared TRELLIS GPU. On a trusted LAN that may be acceptable; exposed any wider
 * it is not. Set BOTH variables to require a login:
 *
 *   STLHUB_AUTH_USER, STLHUB_AUTH_PASSWORD
 *
 * Basic, not sessions: there are no user accounts to model, browsers handle the
 * prompt and resend the header on every same-origin request (fetch, <img>,
 * downloads) without any client code, and it is only ever served over TLS here.
 *
 * Network allowlisting is NOT an alternative on this cluster: klipper's service
 * load balancer masquerades source addresses, so the app and Traefik both see a
 * node IP rather than the client's.
 *
 * Read per call, not at module load, so the standalone build picks the values up
 * from the pod's environment rather than from whatever was set at build time.
 */
export type AuthState = "disabled" | "enabled" | "misconfigured";

export function authState(): AuthState {
  const user = process.env.STLHUB_AUTH_USER ?? "";
  const password = process.env.STLHUB_AUTH_PASSWORD ?? "";
  if (!user && !password) return "disabled";
  // Half a credential is a mistake, and the safe reading of a mistake is closed.
  if (!user || !password) return "misconfigured";
  return "enabled";
}

/** Digest first so the comparison is constant-time regardless of length. */
function same(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

/** Whether an Authorization header carries the configured credentials. */
export function isAuthorized(header: string | null): boolean {
  if (authState() !== "enabled") return false;
  if (!header || !header.toLowerCase().startsWith("basic ")) return false;

  let decoded: string;
  try {
    decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
  } catch {
    return false;
  }
  // The password may contain ':'; the user name may not (RFC 7617).
  const at = decoded.indexOf(":");
  if (at === -1) return false;

  const userOk = same(decoded.slice(0, at), process.env.STLHUB_AUTH_USER ?? "");
  const passwordOk = same(decoded.slice(at + 1), process.env.STLHUB_AUTH_PASSWORD ?? "");
  // Both evaluated before combining, so a wrong user costs the same as a wrong password.
  return userOk && passwordOk;
}
