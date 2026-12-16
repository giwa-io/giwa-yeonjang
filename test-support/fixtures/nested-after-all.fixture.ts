import { afterAll, describe, it } from 'vitest';

// A blocked request in a nested suite's afterAll, followed by a test of the outer
// suite: the file fails for it, not that next test.
describe('nested', () => {
  afterAll(async () => {
    await fetch('https://example.com/nested-after-all').catch(() => undefined);
  });
  it('makes no request', () => {});
});

it('runs after the nested suite and makes no request', () => {});
