import { it } from 'vitest';

// The first test leaves a timer that makes a blocked request after its check; the
// second keeps the file running meanwhile. The late request fails the run.
it('leaves a request behind', () => {
  setTimeout(() => { void fetch('https://example.com/late-test').catch(() => undefined); }, 20);
});

it('outlasts the first test', async () => {
  await new Promise((resolve) => setTimeout(resolve, 200));
});
