import { beforeEach, describe, it } from 'vitest';

// Two tests run side by side; the slow one's cleanup makes a blocked request after
// the fast one has finished. It fails the slow one — not the fast one, not the file.
describe.concurrent('side by side', () => {
  beforeEach(({ task }) => async () => {
    if (task.name !== 'slow') return;
    await fetch('https://example.com/concurrent').catch(() => undefined);
  });

  it('fast', async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it('slow', async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
});
