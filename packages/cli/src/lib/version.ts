/**
 * The CLI version reported by `giwa --version`.
 *
 * `__GIWA_CLI_VERSION__` is replaced with the literal from package.json at build
 * time (see tsup.config.ts), so the shipped bundle cannot drift from the package
 * manifest and needs no runtime file read.
 *
 * When the source runs unbundled — tests, `tsx src/index.ts` — the define is not
 * applied, so fall back to reading package.json relative to this file.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

declare const __GIWA_CLI_VERSION__: string | undefined;

/**
 * Read the version from the package manifest.
 *
 * The path is relative to this file's location in `src/lib/`, so it is only
 * correct when running unbundled. The bundle at `dist/index.js` sits one level
 * below the package root, not two, and would resolve to `packages/package.json`.
 *
 * That mismatch is why a failure here throws rather than returning a placeholder:
 * if the build ever stops injecting `__GIWA_CLI_VERSION__`, this path runs from
 * the bundle, misses, and a silent default would make `giwa --version` report a
 * version the package never had — the exact drift this module exists to prevent.
 */
function readVersionFromManifest(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const manifestPath = join(here, '..', '..', 'package.json');

  let raw: string;
  try {
    raw = readFileSync(manifestPath, 'utf8');
    /* c8 ignore start -- unreachable unbundled: the manifest is two levels up from src/lib */
  } catch (cause) {
    throw new Error(
      `Could not read the CLI version from ${manifestPath}. A bundled build should ` +
        `have __GIWA_CLI_VERSION__ injected at build time; check tsup.config.ts.`,
      { cause },
    );
  }
  /* c8 ignore stop */

  const version = (JSON.parse(raw) as { version?: unknown }).version;
  /* c8 ignore start -- defensive: check 5 in check-docs.mjs fails first if the version is missing */
  if (typeof version !== 'string' || version === '') {
    throw new Error(`${manifestPath} declares no "version" string.`);
  }
  /* c8 ignore stop */

  return version;
}

export const CLI_VERSION: string =
  typeof __GIWA_CLI_VERSION__ === 'string' ? __GIWA_CLI_VERSION__ : readVersionFromManifest();
