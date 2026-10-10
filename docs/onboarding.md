# Welcome and workspace routing

TASK-108 candidate, not deployed. The workspace lives at `/app`; existing
`/project/[id]` links and private `/api/**` endpoints retain their paths. The
Next.js root redirects to `/app` and no longer renders the workspace. Its shared
header links to `/app` and uses an ordinary `/cdn-cgi/access/logout` anchor.

The public welcome is a separate backend built from `welcome/Dockerfile` with
the repository root as its build context. It serves only GET/HEAD at exact `/`
(query strings are ignored), using self-contained HTML, inline CSS and SVG.
The only script checks the protected `/api/auth/session` endpoint using
same-origin credentials, manual redirect handling and no cache. Only its empty
204 response navigates to `/app`; denied, redirected or failed checks leave the
welcome visible. CSP permits that exact script by SHA-256 and same-origin fetch.
There are no forms, external assets or private data fetches. The static backend
does not inspect identities. Sign in with Google navigates to `/app`; Request access navigates to
`/onboarding`, which the separate LaminarAuth enrollment service will own.

`k8s/welcome.yaml` prepares the static Deployment, Service and NetworkPolicy.
Its candidate image tag must be replaced with the reviewed immutable digest
before rollout. The backend mounts no data, secrets or service-account token;
it accepts traffic from Traefik on pod port 8080. It needs no outbound access.
The namespace's existing DNS policy still permits DNS egress.

`k8s/welcome-ingress.yaml` matches only `Host: stl.wehden.com` and `Path: /`
with `pathType: Exact`, priority 1000, and the existing identity-header stripping
middleware. It omits ForwardAuth only for this exact welcome handler. The
existing protected Prefix `/` ingress in `k8s/ingress.yaml` remains unchanged,
including identity stripping followed by LaminarAuth validation. No public
exception is added for Next.js assets, image optimization, APIs or project pages.
The session endpoint must retain the same ForwardAuth and optional Basic-auth
checks as the other private APIs; its handler never independently proves identity.

Deploy the workspace move before enabling the welcome exception. The reviewed
rollout must align the Cloudflare exact-root exception, enrollment audience/path
and origin rules. Keep the Laminar protected root registry route in place.
Verify anonymous and forged-header requests at both edge and origin, including
query strings, encoded paths and RSC/prefetch requests. Local backend tests do
not prove the live Cloudflare/Traefik boundary.

Local checks: `npm test`, `npm run lint`, `npm run build`. The welcome HTTP tests
exercise exact matching, navigation links, RSC/header isolation and method
rejection. Start its local preview with `HOST=127.0.0.1 PORT=3098 node
welcome/server.mjs`. Logout session behavior and return location require real
Access browser acceptance at reviewed rollout.
