import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The test-wide network guard's policy and record, kept apart from
 * `vitest.setup.ts` (which installs it) so the guard's own tests can check the
 * policy directly.
 *
 * Unit tests must not reach live endpoints. A test that does passes locally and
 * then fails wherever egress is restricted or the endpoint is rate limited — a
 * client built with a bare `http()` quietly sends its requests to the public
 * GIWA Sepolia RPC.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The origin a request would reach if it is not allowed — anything but plain
 * HTTP(S) to localhost — or null when it is. Parsed instead of pattern-matched,
 * so the same URL is treated alike as a string, a URL, or a Request. Origin only:
 * the path or query of an RPC URL can carry an API key, and this ends up in logs.
 */
export function blockedOrigin(input: string | URL | Request): string | null {
  let url: URL;
  try {
    url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  } catch {
    return 'a non-URL target';
  }
  return ['http:', 'https:'].includes(url.protocol) && LOCAL_HOSTS.has(url.hostname) ? null : url.origin;
}

/** Blocked attempts that one check will read — and whether it has already. */
export interface AttemptRecord {
  attempts: string[];
  checked: boolean;
}

/**
 * The record a blocked attempt goes to: `vitest.setup.ts` runs each file (its
 * suite hooks) and, inside it, each test (with its hooks and cleanup) in an async
 * context with a record of its own. So a test running alongside another cannot
 * take or leave the other's, a file run after another (`--no-isolate`) starts
 * afresh, and work a test or file left running (a timer, an unawaited promise)
 * still reports to the record it started in.
 */
export const attemptRecords = new AsyncLocalStorage<AttemptRecord>();

/** Attempts made outside any file's context (at import time), read with the file's. */
export const unscopedAttempts: string[] = [];

/**
 * The running test's blocked attempts, not yet accounted for. A test that means
 * to hit the guard takes them out with `blockedAttempts().splice(0)`.
 */
export function blockedAttempts(): string[] {
  const own = attemptRecords.getStore();
  if (!own) throw new Error('blockedAttempts() is only available inside a test.');
  return own.attempts;
}

function record(origin: string): void {
  const own = attemptRecords.getStore();
  if (!own) {
    unscopedAttempts.push(origin);
    return;
  }
  if (!own.checked) {
    own.attempts.push(origin);
    return;
  }
  // Its check has run: something left behind made the request. Thrown on its own
  // (not to the caller, which may catch it), so vitest reports it as an
  // unhandled error and fails the run it happens in — watch mode included.
  const error = new Error(
    `A request was blocked after its test or file had been checked: ${origin}. ` +
      'Something a test left running (a timer, an unawaited promise) made it.',
  );
  queueMicrotask(() => {
    throw error;
  });
}

/**
 * `fetch` behind the guard. A blocked request is refused with an `AbortError`:
 * viem passes that through as is, while any other error it wraps in an
 * HttpRequestError that carries the full URL — path and query, an API key with
 * them — into the test log.
 *
 * Local requests do not follow redirects (`redirect: 'error'`): with the default
 * `'follow'`, a localhost response pointing elsewhere would send the request out
 * without passing through this check again. A test that wants to see a redirect
 * passes `redirect: 'manual'`.
 */
export function guardedFetch(realFetch: typeof fetch): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const blocked = blockedOrigin(input);
    if (blocked !== null) {
      record(blocked);
      return Promise.reject(new DOMException(
        `Network access is blocked in tests: ${blocked}. ` +
          'Use createMockTransport for viem clients or stub fetch with vi.stubGlobal.',
        'AbortError',
      ));
    }
    const requested = init?.redirect ?? (input instanceof Request ? input.redirect : 'follow');
    return realFetch(input, { ...init, redirect: requested === 'manual' ? 'manual' : 'error' });
  }) as typeof fetch;
}
