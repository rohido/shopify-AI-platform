import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Real Chromium: pages load, settle and get screenshotted.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
