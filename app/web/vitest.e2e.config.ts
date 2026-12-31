import { defineConfig } from 'vitest/config';

import base from './vitest.config';

/** The browser tests (e2e/README.md): one app and one browser, one file after the other. */
export default defineConfig({
  ...base,
  test: {
    environment: 'node',
    include: ['e2e/**/*.e2e.ts'],
    globalSetup: ['e2e/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
