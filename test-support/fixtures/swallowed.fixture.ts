import { it } from 'vitest';

// Catches the guard's error and carries on: the setup's afterEach still fails it.
it('swallows a blocked request', async () => {
  await fetch('https://example.com/').catch(() => undefined);
});

it('makes no request', () => {});
