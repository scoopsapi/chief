import { defineConfig } from "vitest/config";

// On-chain tests (`npm run test:chain`): a Surfpool copy of mainnet in Docker, the swap guard built from source, real
// Jupiter routes. Kept apart from `npm test` and `npm run test:e2e`. One chain, so files and tests run one at a time.
export default defineConfig({
  test: {
    include: ["test/chain/**/*.chain.ts"],
    environment: "node",
    globalSetup: ["test/chain/support/global-setup.ts"],
    testTimeout: 180_000,
    hookTimeout: 600_000,
    fileParallelism: false,
    maxWorkers: 1,
  },
});
