import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPublicClient, http } from 'viem';
import { giwaSepolia } from 'viem/chains';

import { attemptRecords, blockedAttempts, blockedOrigin, guardedFetch } from '../../../test-support/network-guard';

// Exercises the guard installed by vitest.setup.ts: no test may reach a live
// endpoint, including through a redirect from an allowed localhost response.
let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/ok') return res.end('ok');
    if (req.url === '/to-external') {
      res.writeHead(302, { location: 'https://example.com/' });
      return res.end();
    }
    if (req.url === '/to-local') {
      res.writeHead(307, { location: '/ok' });
      return res.end();
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('test network guard', () => {
  it('blocks a request to an external host', async () => {
    await expect(fetch('https://example.com/')).rejects.toThrow(/Network access is blocked in tests/);
    // Meant: take the attempt out so the per-test check does not fail this test.
    expect(blockedAttempts().splice(0)).toEqual(['https://example.com']);
  });

  it('keeps the RPC URL out of the error viem builds from a blocked request', async () => {
    // A TypeError would be wrapped by viem in an HttpRequestError carrying the full
    // URL — path and query with the key; an AbortError is passed through as is.
    const client = createPublicClient({
      chain: giwaSepolia,
      transport: http('https://rpc.example.com/v2/FAKE_SECRET?token=abc', { retryCount: 0 }),
    });
    const error = await client.getCode({ address: '0x0000000000000000000000000000000000000001' }).catch((e: unknown) => e);
    const logged = `${String((error as Error).message)} ${JSON.stringify(error, Object.getOwnPropertyNames(error))}`;
    expect(logged).not.toMatch(/FAKE_SECRET|token=abc/);
    expect(blockedAttempts().splice(0)).toEqual(['https://rpc.example.com']);
  });

  describe('policy (blockedOrigin)', () => {
    it.each([
      ['https://example.com/x?key=1', 'https://example.com'],
      ['http://localhost:8545', null],
      ['http://127.0.0.1:1/x', null],
      ['http://[::1]:1/', null],
      ['ws://127.0.0.1:1/', 'ws://127.0.0.1:1'],
      ['not a url', 'a non-URL target'],
    ])('%s → %s', (input, expected) => {
      expect(blockedOrigin(input)).toBe(expected);
    });
  });

  it('allows a localhost request', async () => {
    const res = await fetch(`${base}/ok`);
    await expect(res.text()).resolves.toBe('ok');
  });

  // Check the reason, not just that it failed: a guard that followed the redirect
  // would also fail where egress is blocked (DNS or connect error), and the test
  // would pass for the wrong reason.
  const refusedRedirect = { cause: expect.objectContaining({ message: 'unexpected redirect' }) };

  it('blocks a localhost response that redirects to an external host', async () => {
    // Without the guard, the default redirect: 'follow' would reach example.com.
    await expect(fetch(`${base}/to-external`)).rejects.toMatchObject(refusedRedirect);
  });

  it('does not follow redirects for local requests, even to localhost', async () => {
    // The guard refuses to follow redirects rather than re-implement fetch's
    // redirect rules; a test that needs one passes redirect: 'manual'.
    await expect(fetch(`${base}/to-local`)).rejects.toMatchObject(refusedRedirect);
  });

  it('treats the same local URL alike as a string, URL, or Request', async () => {
    const url = `${base}?ready=1`; // no "/" before the query
    for (const input of [url, new URL(url), new Request(url)]) {
      const res = await fetch(input);
      expect(res.status).toBe(404);
    }
  });

  it('keeps the path and query of a blocked URL out of the error message', async () => {
    const error = await fetch('https://rpc.example.com/v2/SECRET_KEY?token=abc').catch((e) => e);
    expect(String(error)).toContain('https://rpc.example.com');
    expect(String(error)).not.toContain('SECRET_KEY');
    expect(String(error)).not.toContain('token=abc');
    expect(blockedAttempts().splice(0)).toEqual(['https://rpc.example.com']);
  });

  it('fails a test that hits the guard and catches the error (checked in afterEach)', async () => {
    // A caller that swallows the error (resolveABI falling back to a built-in ABI)
    // would pass otherwise. Here the attempt is recorded for the afterEach check.
    await fetch('https://example.com/').catch(() => undefined);
    expect(blockedAttempts()).toEqual(['https://example.com']);
    blockedAttempts().splice(0);
  });

  it("leaves the redirect to the caller with redirect: 'manual'", async () => {
    const res = await fetch(`${base}/to-external`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://example.com/');
  });
});

describe('a request blocked after its record was checked', () => {
  it('is thrown on its own, not kept in a record nothing reads any more', async () => {
    // What a timer left by a finished test or file runs into: its record is closed.
    const queued: Array<() => void> = [];
    const spy = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((fn) => { queued.push(fn); });
    const closed = { attempts: [] as string[], checked: true };
    const guarded = guardedFetch(fetch);
    try {
      await attemptRecords.run(closed, () => guarded('https://example.com/late').catch(() => undefined));
    } finally {
      spy.mockRestore();
    }
    expect(closed.attempts).toEqual([]);
    expect(queued).toHaveLength(1);
    expect(() => queued[0]()).toThrow('A request was blocked after its test or file had been checked: https://example.com');
  });
});
