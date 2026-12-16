/**
 * Test-wide network guard: see `test-support/network-guard.ts`.
 *
 * Replacing `fetch` here makes a dependency on a live endpoint fail immediately
 * and with a clear message, on every machine. Tests that need HTTP responses stub
 * `fetch` themselves (`vi.stubGlobal('fetch', …)`), which takes precedence over
 * this guard; viem clients should use `createMockTransport` from the test helpers.
 */
import { aroundAll, aroundEach } from 'vitest';

import { attemptRecords, guardedFetch, unscopedAttempts } from './test-support/network-guard';
import type { AttemptRecord } from './test-support/network-guard';

globalThis.fetch = guardedFetch(globalThis.fetch);

function failOnBlocked(attempts: string[], who: string): void {
  const taken = attempts.splice(0);
  if (taken.length > 0) {
    throw new Error(
      `${who} tried to reach the network (blocked): ${taken.join(', ')}. ` +
        'Stub the request (createMockTransport, vi.stubGlobal) instead.',
    );
  }
}

// A blocked request fails the test that made it, even when its caller caught the
// error and carried on — in the test, its hooks, or the cleanup a beforeEach
// returns (which runs after the afterEach hooks). This setup's `aroundEach` is the
// outermost (registered first), so `runTest()` returns only after all of them. It
// runs in an async context with the test's own record (see `attemptRecords`).
aroundEach(async (runTest) => {
  const record: AttemptRecord = { attempts: [], checked: false };
  try {
    await attemptRecords.run(record, runTest);
  } finally {
    record.checked = true;
  }
  failOnBlocked(record.attempts, 'This test');
});

// A request made between tests (a nested suite's afterAll, a beforeAll's cleanup)
// fails the file, not the next test — checked once the whole file has run, its
// cleanup included: this setup's `aroundAll` is the outermost (registered first),
// so `runSuite()` returns only after every hook and cleanup inside it. The file
// runs in a context with a record of its own, so it does not share one with
// another file (`--no-isolate`).
aroundAll(async (runSuite) => {
  const record: AttemptRecord = { attempts: [], checked: false };
  try {
    await attemptRecords.run(record, runSuite);
  } finally {
    record.checked = true;
  }
  failOnBlocked([...record.attempts, ...unscopedAttempts.splice(0)], 'This file (outside its tests)');
});
