import { defineConfig } from 'vitest/config';

/** End-to-end smoke suite (P5-09): runs against a live local stack, outside `pnpm check`. */
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
