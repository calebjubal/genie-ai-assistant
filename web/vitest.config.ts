import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// `npm run test:live` needs a running deployment, so it is not part of `npm test`.
const live = process.env.npm_lifecycle_event === "test:live";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { include: [live ? "tests/live/*.test.ts" : "tests/*.test.ts"], testTimeout: live ? 40_000 : 5_000 },
});
