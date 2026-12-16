import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/**
 * Runs the network guard's fixture files, each in a vitest of its own, with the
 * repository's setup (see `packages/core/test/network-guard-hooks.test.ts`).
 */
export default defineConfig({
  test: {
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['*.fixture.ts'],
    setupFiles: [fileURLToPath(new URL('../../vitest.setup.ts', import.meta.url))],
  },
});
