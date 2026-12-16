import { beforeEach, it } from 'vitest';

// A blocked request in the cleanup a beforeEach returns (run after the afterEach
// hooks) fails that test, not the file.
let calls = 0;
beforeEach(() => () => {
  if (++calls === 1) return fetch('https://example.com/each-cleanup').then(() => undefined, () => undefined);
});

it('has a cleanup that makes a request', () => {});

it('has a cleanup that makes none', () => {});
