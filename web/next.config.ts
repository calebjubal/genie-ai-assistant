import type { NextConfig } from "next";

const config: NextConfig = {
  // Why: `next dev` otherwise writes an AGENTS.md with instructions for AI
  // tools into the repository. Our own documents say how to work here.
  agentRules: false,
  // The round "N" of `next dev` covered the message box. Errors still show.
  devIndicators: false,
  experimental: { agentUpgrade: false },
};

export default config;
