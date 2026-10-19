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
    // Keep a byte beyond the 64 MiB STL limit visible to the streaming
    // validator: Next proxy otherwise silently truncates larger bodies.
    proxyClientMaxBodySize: "65mb",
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
