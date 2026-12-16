import { resolve } from 'node:path';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@giwa-io/core': resolve(__dirname, 'packages/core/src/index.ts'),
      '@giwa-io/cli': resolve(__dirname, 'packages/cli/src/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['packages/*/test/**/*.test.ts'],
    // Blocks outbound fetch so no test can depend on a live endpoint (see the file).
    setupFiles: ['./vitest.setup.ts'],
    // vitest defaults to 5s. Every test mocks its RPC calls, but a loaded CI
    // runner can spend seconds in module transform alone, enough for an
    // `await import(...)` to time out. 20s keeps a genuinely hung test failing
    // fast while leaving room for a slow runner.
    testTimeout: 20_000,
    // Hooks have their own budget (10s by default) and would hit the same wall:
    // packages/cli/test/commands/contract.test.ts uses async beforeEach.
    hookTimeout: 20_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'clover'],
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/index.ts', '**/types.ts', '**/server.ts'],
      thresholds: {
        branches: 95,
        functions: 95,
        lines: 95,
        statements: 95,
      },
    },
  },
});

