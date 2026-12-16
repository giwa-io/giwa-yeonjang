import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CLI_VERSION } from '../../src/lib/version';

const manifest = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'),
    'utf8',
  ),
) as { version: string };

describe('CLI_VERSION', () => {
  it('matches the version declared in package.json', () => {
    // Tests run unbundled, so this exercises the manifest-reading fallback —
    // the path that must agree with the build-time define.
    expect(CLI_VERSION).toBe(manifest.version);
  });

  it('is a semver string rather than the 0.0.0 error sentinel', () => {
    expect(CLI_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(CLI_VERSION).not.toBe('0.0.0');
  });
});
