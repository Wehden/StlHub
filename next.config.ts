import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // better-sqlite3 loads a native binding, so it must stay external to the
  // server bundle rather than being traced and rewritten.
  serverExternalPackages: ["better-sqlite3"],
  // Emits .next/standalone with only the files the server needs, which is what
  // the container image copies. See node_modules/next/dist/docs -> config/output.
  output: "standalone",
  turbopack: {
    // Pin the workspace root: a lockfile in a parent directory outside this repo
    // would otherwise be picked up and warned about on every build.
    root: path.resolve(__dirname),
  },
};

export default nextConfig;
