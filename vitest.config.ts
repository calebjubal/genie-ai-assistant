import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    // Why: each file starts its own in-memory Postgres and loads 3,000 dishes.
    hookTimeout: 60_000,
  },
});
