import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // better-sqlite3 loads a native binding, so it must stay external to the
  // server bundle rather than being traced and rewritten.
  serverExternalPackages: ["better-sqlite3"],
  // Emits .next/standalone with only the files the server needs, which is what
  // the container image copies. See node_modules/next/dist/docs -> config/output.
  output: "standalone",
  // Private artifact requests must go directly through identity/ownership checks.
  images: { unoptimized: true, localPatterns: [], remotePatterns: [] },
  async headers() {
    return [{ source: "/api/:path*", headers: [{ key: "Cache-Control", value: "private, no-store, max-age=0" }] }];
  },
  experimental: {
    // src/proxy.ts exists (optional Basic auth), and with a proxy Next buffers
    // request bodies up to this cap — default 10MB, silently TRUNCATING beyond it
    // rather than failing. Image uploads are accepted up to MAX_UPLOAD_BYTES
    // (16MB), so without this a 12MB photo would arrive as a corrupt 10MB one.
    // See docs -> config/next-config-js/proxyClientMaxBodySize.
    proxyClientMaxBodySize: "20mb",
  },
  turbopack: {
    // Pin the workspace root: a lockfile in a parent directory outside this repo
    // would otherwise be picked up and warned about on every build. Arrived on
    // main independently as path.join(__dirname); same result, since __dirname
    // is already absolute.
    root: path.resolve(__dirname),
  },
};

export default nextConfig;
