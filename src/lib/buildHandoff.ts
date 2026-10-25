import type { BuildChoice } from "./types";

/** Preserve explicit legacy choices so the API rejects disabled methods instead
 * of silently substituting a paid image build. */
export function handoffMethod(raw: string | null): BuildChoice {
  return raw === "parametric" || raw === "generated-image" || raw === "uploaded-image"
    ? raw
    : "auto";
}
