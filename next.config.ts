import type { NextConfig } from "next";

const config: NextConfig = {
  // Why: PGlite loads WebAssembly from its own folder and breaks if bundled.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  // Why: `next dev` otherwise writes an AGENTS.md with instructions for AI
  // tools into the repository. Our own documents say how to work here.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
