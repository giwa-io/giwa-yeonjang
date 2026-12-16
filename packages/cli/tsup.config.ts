import { readFileSync } from 'node:fs';

import { defineConfig } from 'tsup';

const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version?: unknown };

// Without a version there is nothing to inject: JSON.stringify(undefined) yields
// undefined, which esbuild rejects with a stack trace that says nothing about the
// cause. Fail here with the actual reason instead.
if (typeof version !== 'string' || version === '') {
  throw new Error(
    'packages/cli/package.json has no "version" string; cannot inject the CLI version.',
  );
}

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  banner: { js: '#!/usr/bin/env node' },
  // Not built — see packages/core/tsup.config.ts for the reasoning: tsup embeds
  // `sourcesContent`, so a shipped map publishes the full TypeScript source.
  sourcemap: false,
  clean: true,
  splitting: false,
  // Inject the version at build time so `giwa --version` cannot drift from
  // package.json, and the bundle needs no runtime file read to report it.
  define: { __GIWA_CLI_VERSION__: JSON.stringify(version) },
});
