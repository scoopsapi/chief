import { defineConfig } from "vitest/config";

// End-to-end tests: the built Worker and its agents run in workerd (Miniflare), every outside service is faked at the
// fetch level, and the page runs in Chrome. Kept apart from the unit tests (`npm test`), which run in plain Node.
export default defineConfig({
  test: {
    include: ["test/e2e/**/*.e2e.ts"],
    environment: "node",
    globalSetup: ["test/e2e/support/global-setup.ts"],
    testTimeout: 90_000,
    hookTimeout: 90_000,
    maxWorkers: 4,
  },
});
