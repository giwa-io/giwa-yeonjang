import { writeFileSync } from 'node:fs';

import { afterAll, beforeAll, it } from 'vitest';

// A blocked request after the last test fails the file — once the file's cleanup
// (here a beforeAll's returned function) has run, so it is not skipped.
beforeAll(() => () => {
  if (process.env.CLEANUP_MARKER) writeFileSync(process.env.CLEANUP_MARKER, 'ran');
});

afterAll(async () => {
  await fetch('https://example.com/after-all').catch(() => undefined);
});

it('makes no request', () => {});
