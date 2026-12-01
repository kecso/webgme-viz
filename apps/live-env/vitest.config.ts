import { defineConfig } from 'vitest/config';

/**
 * Live integration suite: a real webgme-engine server (started by the global setup, or an
 * already running one via `LIVE_URL`) driven through headless Chrome.
 * Run with `pnpm test:live` from the repository root.
 */
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['tests/setup/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    reporters: ['default'],
  },
});
