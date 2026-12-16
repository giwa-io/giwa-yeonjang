import { describe, it, expect, vi, afterEach } from 'vitest';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPublicClient, custom, http, keccak256, HttpRequestError, SocketClosedError, TimeoutError, WaitForTransactionReceiptTimeoutError, RpcRequestError, WebSocketRequestError } from 'viem';
import type { Hash, TransactionReceipt } from 'viem';
import { giwaSepolia, giwaSepoliaPreconf } from 'viem/chains';

import { GIWAError, GIWAErrorCode, createGIWAClient, createLocalAccount, getReceiptInclusion } from '@giwa-io/core';
import { transferEth } from '../../src/actions/transfer/transfer-eth';
import { waitForBlockSealed, waitForReceipt } from '../../src/actions/transaction/inclusion';
import { createMockReadClient, createMockTransport, spyOnReceiptWaiter } from '../helpers/mock-transport';

/**
 * A DOMException from another realm (an iframe): `instanceof DOMException` is
 * false; its tag still says DOMException, and its legacy numeric code is not a
 * JSON-RPC code.
 */
function foreignDomException(name: string, code: number) {
  const foreign = new DOMException('failed', name);
  Object.setPrototypeOf(foreign, Object.create(Error.prototype, {
    name: { value: name },
    code: { value: code },
    [Symbol.toStringTag]: { value: 'DOMException' },
  }));
  return foreign;
}

/** The GIWA public RPC's rate limit as viem's HTTP transport raises it (not retried by viem). */
const rateLimited = () => new RpcRequestError({ body: { method: 'eth_blockNumber' }, error: { code: -32016, message: 'over rate limit' }, url: 'http://rpc.test' });

const SEALED_HASH = ('0x' + 'bb'.repeat(32)) as Hash;
const PROVISIONAL_HASH = ('0x' + 'dd'.repeat(32)) as Hash;
const TX_HASH = ('0x' + 'aa'.repeat(32)) as Hash;

function block(hash: Hash) {
  return {
    hash, number: '0x5', timestamp: '0x60000000', parentHash: '0x' + '00'.repeat(32),
    nonce: '0x0000000000000000', sha3Uncles: '0x' + '00'.repeat(32), logsBloom: '0x' + '00'.repeat(256),
    transactionsRoot: '0x' + '00'.repeat(32), stateRoot: '0x' + '00'.repeat(32),
    receiptsRoot: '0x' + '00'.repeat(32), miner: '0x' + '11'.repeat(20), difficulty: '0x0',
    totalDifficulty: '0x0', extraData: '0x', size: '0x100', gasLimit: '0x1C9C380', gasUsed: '0x0',
    mixHash: '0x' + '00'.repeat(32), transactions: [], uncles: [], baseFeePerGas: '0x1',
  };
}

function receipt() {
  return {
    transactionHash: TX_HASH, blockHash: SEALED_HASH, blockNumber: '0x5',
    from: '0x' + '11'.repeat(20), to: '0x' + '22'.repeat(20), status: '0x1', gasUsed: '0x5208',
    cumulativeGasUsed: '0x5208', effectiveGasPrice: '0x1', contractAddress: null, logs: [],
    logsBloom: '0x' + '00'.repeat(256), transactionIndex: '0x0', type: '0x2',
  };
}

let server: Server | undefined;

afterEach(async () => {
  vi.useRealTimers();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server!.close(resolve));
    server = undefined;
  }
});

describe('getReceiptInclusion', () => {
  it("is 'sealed' when the receipt's block hash resolves", async () => {
    const client = createMockReadClient({ eth_getBlockByHash: () => block(SEALED_HASH) });
    await expect(getReceiptInclusion(client, { blockHash: SEALED_HASH })).resolves.toBe('sealed');
  });

  it("is 'preconfirmed' when the receipt's block hash does not resolve", async () => {
    // A preconfirmed receipt's hash is provisional; the sealed block gets another.
    const client = createMockReadClient({ eth_getBlockByHash: () => null });
    await expect(getReceiptInclusion(client, { blockHash: PROVISIONAL_HASH })).resolves.toBe('preconfirmed');
  });

  it("stays 'preconfirmed' for a provisional receipt even after its height is sealed", async () => {
    // Height alone would say 'sealed' here, presenting the preconfirmation's status
    // as the sealed result. The hash check does not.
    const client = createMockReadClient({
      eth_blockNumber: () => '0x9',
      eth_getBlockByHash: (hash) => (hash === SEALED_HASH ? block(SEALED_HASH) : null),
    });
    await expect(getReceiptInclusion(client, { blockHash: PROVISIONAL_HASH })).resolves.toBe('preconfirmed');
  });

  it.each([undefined, null, '0x1234'])('refuses a receipt whose block hash is %s, without a lookup', async (blockHash) => {
    // viem would read the latest block for a missing hash, and that succeeding
    // would mark an unrelated receipt sealed.
    const lookup = vi.fn(() => block(SEALED_HASH));
    const client = createMockReadClient({ eth_getBlockByHash: lookup, eth_getBlockByNumber: lookup });
    await expect(getReceiptInclusion(client, { blockHash } as never)).rejects.toMatchObject({
      code: GIWAErrorCode.TX_QUERY_FAILED,
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('cancels the block lookup when its signal aborts', async () => {
    const closed = new Promise<void>((resolveClosed) => {
      server = createServer((req, res) => {
        req.on('close', () => { if (!res.writableEnded) resolveClosed(); });
      });
    });
    await new Promise<void>((ready) => server!.listen(0, '127.0.0.1', ready));
    const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    const publicClient = createPublicClient({ chain: giwaSepolia, transport: http(url, { retryCount: 0 }) });
    const stop = new AbortController();
    const run = getReceiptInclusion({ publicClient }, { blockHash: SEALED_HASH }, { signal: stop.signal }).catch((e) => e);
    setTimeout(() => stop.abort(), 100);
    await expect(Promise.race([
      closed.then(() => 'aborted'),
      new Promise((resolve) => setTimeout(() => resolve('still open'), 1_000)),
    ])).resolves.toBe('aborted');
    await run;
  });

  it('fails a lookup error as TX_QUERY_FAILED, the original in cause', async () => {
    const client = createMockReadClient({ eth_getBlockByHash: () => { throw new Error('upstream'); } });
    const error = await getReceiptInclusion(client, { blockHash: SEALED_HASH }).catch((e) => e);
    expect(error).toBeInstanceOf(GIWAError);
    expect(error.code).toBe(GIWAErrorCode.TX_QUERY_FAILED);
    expect(error.cause).toBeInstanceOf(Error);
  });

  it.each([
    ['an HTTP 401', (res: ServerResponse) => { res.writeHead(401, { 'content-type': 'text/plain' }); res.end('unauthorized'); }],
    ['a JSON-RPC error', (res: ServerResponse, id: unknown) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: 'invalid api key' } }));
    }],
  ])("keeps the RPC URL's key out of message and toJSON() on %s", async (_, answer) => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => answer(res, JSON.parse(body).id));
    });
    await new Promise<void>((ready) => server!.listen(0, '127.0.0.1', ready));
    const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1?api_key=example_secret`;
    const publicClient = createPublicClient({ chain: giwaSepolia, transport: http(url, { retryCount: 0 }) });
    const error = await getReceiptInclusion({ publicClient }, { blockHash: SEALED_HASH }).catch((e) => e);
    expect(error.code).toBe(GIWAErrorCode.TX_QUERY_FAILED);
    // viem's own error, in cause, does carry it — the reason it stays out of the rest.
    expect(String(error.cause?.message)).toContain('example_secret');
    expect(error.message).not.toContain('example_secret');
    expect(JSON.stringify(error.toJSON())).not.toContain('example_secret');
  });
});

describe('waitForBlockSealed', () => {
  it('returns true immediately when the block is already sealed', async () => {
    const handler = vi.fn(() => '0x5');
    const client = createMockReadClient({ eth_blockNumber: handler });

    await expect(waitForBlockSealed(client, 5n)).resolves.toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('polls until the block is sealed', async () => {
    const heads = ['0x3', '0x4', '0x5'];
    const client = createMockReadClient({ eth_blockNumber: () => heads.shift() ?? '0x5' });

    await expect(waitForBlockSealed(client, 5n, { pollIntervalMs: 1 })).resolves.toBe(true);
    expect(heads).toHaveLength(0);
  });

  it('keeps polling after a failed lookup (a rate limit) instead of ending the wait', async () => {
    let calls = 0;
    const client = createMockReadClient({
      eth_blockNumber: () => {
        if (++calls === 1) throw rateLimited();
        return '0x5';
      },
    });
    await expect(waitForBlockSealed(client, 5n, { pollIntervalMs: 1 })).resolves.toBe(true);
    expect(calls).toBe(2);
  });

  it('throws the last error when lookups are still failing at the deadline', async () => {
    vi.useFakeTimers();
    const client = createMockReadClient({
      eth_blockNumber: () => { throw rateLimited(); },
    });
    const run = waitForBlockSealed(client, 5n, { timeoutMs: 1_000, pollIntervalMs: 250 });
    const settled = run.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await settled).toMatchObject({ message: expect.stringContaining('over rate limit') });
  });

  // Errors as viem's HTTP transport raises them, on a client that does not retry
  // them itself: only this loop decides whether to look again.
  const failingOnce = (error: Error) => {
    let calls = 0;
    const publicClient = createPublicClient({
      chain: giwaSepolia,
      transport: custom({
        request: async ({ method }: { method: string }) => {
          if (method !== 'eth_blockNumber') throw new Error(`unexpected ${method}`);
          if (++calls === 1) throw error;
          return '0x5';
        },
      }, { retryCount: 0 }),
    });
    return { client: { publicClient }, calls: () => calls };
  };
  const body = { method: 'eth_blockNumber' };
  const URL = 'http://rpc.test';
  const retryAfter = (value: string) => new Headers({ 'Retry-After': value });

  it.each([
    ['a timeout', new TimeoutError({ body, url: URL })],
    ["a custom() transport's own timeout (AbortSignal.timeout(): DOMException TimeoutError)", new DOMException('The operation was aborted due to timeout', 'TimeoutError')],
    ["a network failure from the provider (DOMException NetworkError)", new DOMException('A network error occurred.', 'NetworkError')],
    ['a network failure from another realm (DOMException NetworkError, legacy code 19)', foreignDomException('NetworkError', 19)],
    ['a timeout from another realm (DOMException TimeoutError, legacy code 23)', foreignDomException('TimeoutError', 23)],
    ["a provider's HTTP 503 whose cause is a DOMException SyntaxError (the status decides)", Object.assign(new Error('unavailable'), { status: 503, cause: new DOMException('bad', 'SyntaxError') })],
    ["a provider's HTTP 429 whose cause is a DOMException SyntaxError (the status decides)", Object.assign(new Error('too many requests'), { status: 429, cause: new DOMException('bad', 'SyntaxError') })],
    ['a WebSocket that closed', new SocketClosedError({ url: 'wss://rpc.test' })],
    ['a failed WebSocket request', new WebSocketRequestError({ body, url: 'wss://rpc.test', details: 'socket error' })],
    ['a dropped connection', new HttpRequestError({ body, url: URL })],
    ['an HTTP 503', new HttpRequestError({ body, status: 503, url: URL })],
    ['an HTTP 408', new HttpRequestError({ body, status: 408, url: URL })],
    ['a JSON-RPC error on an HTTP 502', new RpcRequestError({ body, error: { code: -32000, message: 'bad gateway' }, status: 502, url: URL })],
    ['a JSON-RPC internal error (-32603)', new RpcRequestError({ body, error: { code: -32603, message: 'internal error' }, url: URL })],
    ['a JSON-RPC error on an HTTP 408', new RpcRequestError({ body, error: { code: -32000, message: 'request timeout' }, status: 408, url: URL })],
    ["QuickNode's rate limit (-32007)", new RpcRequestError({ body, error: { code: -32007, message: '15/second request limit reached' }, url: URL })],
    ['a rate limit as JSON-RPC code 429 on an HTTP 200', new RpcRequestError({ body, error: { code: 429, message: 'Too Many Requests' }, url: URL })],
    ['a non-retryable-looking JSON-RPC code on an HTTP 503', new RpcRequestError({ body, error: { code: -32000, message: 'unavailable' }, status: 503, url: URL })],
    ["a custom() provider's rate limit (-32016), wrapped by viem", Object.assign(new Error('over rate limit'), { code: -32016 })],
    ["a custom() provider's dropped connection (ECONNRESET, viem's -1)", Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })],
    ['an unknown failure from a custom() provider (viem\'s -1)', new Error('boom')],
    ["a custom() provider's error with HTTP 503 (wrapped as viem's -1)", Object.assign(new Error('unavailable'), { status: 503 })],
    ["a custom() provider's rate limit (-32016) received on an HTTP 200", Object.assign(new Error('over rate limit'), { status: 200, code: -32016 })],
    ['a JSON-RPC rate limit recorded with an HTTP 200', new RpcRequestError({ body, error: { code: -32016, message: 'over rate limit' }, status: 200, url: URL })],
    ["a custom() provider's own -1 (its cause says -32602) on an HTTP 200", Object.assign(new Error('unknown error'), { status: 200, code: -1, cause: Object.assign(new Error('invalid params'), { code: -32602 }) })],
    ['a JSON-RPC -1 on an HTTP 200', new RpcRequestError({ body, error: { code: -1, message: 'unknown error' }, url: URL })],
    ['a 429 whose Retry-After is an HTTP date already past', new HttpRequestError({ body, status: 429, headers: retryAfter(new Date(Date.now() - 60_000).toUTCString()), url: URL })],
    ['a 429 with an unreadable Retry-After', new HttpRequestError({ body, status: 429, headers: retryAfter('soon'), url: URL })],
    ['a 429 with an empty Retry-After', new HttpRequestError({ body, status: 429, headers: retryAfter(' '), url: URL })],
  ])('looks again after %s', async (_, error) => {
    const rpc = failingOnce(error);
    await expect(waitForBlockSealed(rpc.client, 5n, { timeoutMs: 3_000, pollIntervalMs: 1 })).resolves.toBe(true);
    expect(rpc.calls()).toBe(2);
  });

  it.each([
    ['a JSON-RPC rejection (-32602 invalid params)', new RpcRequestError({ body, error: { code: -32602, message: 'invalid params' }, url: URL })],
    ['an HTTP 403', new HttpRequestError({ body, status: 403, url: URL })],
    ['an unserved method (-32601), even on an HTTP 503', new RpcRequestError({ body, error: { code: -32601, message: 'method not found' }, status: 503, url: URL })],
    ['a JSON-RPC error on an HTTP 400', new RpcRequestError({ body, error: { code: -32000, message: 'bad request' }, status: 400, url: URL })],
    ['an internal-error body (-32603) on an HTTP 403', new RpcRequestError({ body, error: { code: -32603, message: 'internal error' }, status: 403, url: URL })],
    ['a rate-limit body (-32005) on an HTTP 401', new RpcRequestError({ body, error: { code: -32005, message: 'limit exceeded' }, status: 401, url: URL })],
    ["a custom() provider's unserved method (-32601)", Object.assign(new Error('method not found'), { code: -32601 })],
    ["a custom() provider's error with HTTP 403 (wrapped as viem's -1)", Object.assign(new Error('forbidden'), { status: 403 })],
    ["a custom() provider's error whose cause is an unserved method", Object.assign(new Error('provider failed'), { cause: Object.assign(new Error('no such method'), { code: -32601 }) })],
    ["a request the custom() provider aborted itself (DOMException AbortError)", new DOMException('This operation was aborted', 'AbortError')],
    ["the same abort wrapped in the provider's own error (viem's -1 around it)", new Error('request failed', { cause: new DOMException('This operation was aborted', 'AbortError') })],
    ["a provider's HTTP 403 whose cause is a DOMException NetworkError (the status decides)", Object.assign(new Error('forbidden'), { status: 403, cause: new DOMException('net', 'NetworkError') })],
    ["a provider's unserved method (-32601) whose cause is a DOMException NetworkError", Object.assign(new Error('no such method'), { code: -32601, cause: new DOMException('net', 'NetworkError') })],
    ["a configuration error from the provider (DOMException SyntaxError, viem's -1 around it)", new DOMException("Failed to construct 'WebSocket': The URL 'ws//bad' is invalid.", 'SyntaxError')],
    ["a custom() provider's invalid params (-32602) under an HTTP 200, wrapped as viem's -1", Object.assign(new Error('provider failed'), { status: 200, cause: Object.assign(new Error('invalid params'), { code: -32602 }) })],
  ])('throws %s at once', async (_, error) => {
    const rpc = failingOnce(error);
    await expect(waitForBlockSealed(rpc.client, 5n, { timeoutMs: 3_000, pollIntervalMs: 1 })).rejects.toBeDefined();
    expect(rpc.calls()).toBe(1);
  });

  it('throws at once, without retrying, when the RPC does not serve eth_blockNumber (-32601)', async () => {
    let calls = 0;
    const client = createMockReadClient({
      eth_blockNumber: () => {
        calls++;
        throw new RpcRequestError({ body: { method: 'eth_blockNumber' }, error: { code: -32601, message: 'the method eth_blockNumber does not exist' }, url: 'http://rpc.test' });
      },
    });
    await expect(waitForBlockSealed(client, 5n, { pollIntervalMs: 1 })).rejects.toThrow(/does not exist/);
    expect(calls).toBe(1);
  });

  it('ends on an error whose causes form a cycle (thrown at once, no endless walk)', async () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    (a as { cause?: unknown }).cause = b;
    const publicClient = createPublicClient({ chain: giwaSepolia, transport: custom({ request: async () => { throw a; } }, { retryCount: 0 }) });
    await expect(waitForBlockSealed({ publicClient }, 5n, { timeoutMs: 1_000, pollIntervalMs: 1 })).rejects.toBeDefined();
  });

  it('throws at once on an auth failure (HTTP 401)', async () => {
    let calls = 0;
    const client = createMockReadClient({
      eth_blockNumber: () => { calls++; throw new HttpRequestError({ url: 'http://rpc.test', status: 401, body: { method: 'eth_blockNumber' } }); },
    });
    await expect(waitForBlockSealed(client, 5n, { pollIntervalMs: 1 })).rejects.toBeInstanceOf(HttpRequestError);
    expect(calls).toBe(1);
  });

  it('returns false, not the earlier rate limit, when the caller cancels', async () => {
    // First lookup rate limited; the caller aborts its transport signal during
    // the next one. That is a cancellation, not a lookup failure.
    let lookups = 0;
    const cancelServer = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const { id } = JSON.parse(body);
        if (++lookups === 1) {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32016, message: 'over rate limit' } }));
        }
        // Later lookups never answer.
      });
    });
    await new Promise<void>((ready) => cancelServer.listen(0, '127.0.0.1', ready));
    try {
      const caller = new AbortController();
      const publicClient = createPublicClient({
        chain: giwaSepolia,
        transport: http(`http://127.0.0.1:${(cancelServer.address() as AddressInfo).port}`, { retryCount: 0, fetchOptions: { signal: caller.signal } }),
      });
      const run = waitForBlockSealed({ publicClient }, 5n, { timeoutMs: 3_000, pollIntervalMs: 50 });
      setTimeout(() => caller.abort(), 300);
      await expect(run).resolves.toBe(false);
      expect(lookups).toBe(2);
    } finally {
      cancelServer.closeAllConnections();
      await new Promise((done) => cancelServer.close(done));
    }
  });

  /** A local RPC answering each eth_blockNumber with the next of `answers` (status, headers, result). */
  async function headServer(
    answers: Array<{ status: number; headers?: Record<string, string>; result?: string; text?: string }>,
    transport: { retryCount?: number } = { retryCount: 0 },
  ) {
    const times: number[] = [];
    const srv = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const { id } = JSON.parse(body);
        const answer = answers[Math.min(times.length, answers.length - 1)];
        times.push(Date.now());
        res.writeHead(answer.status, { 'content-type': answer.text ? 'text/plain' : 'application/json', ...answer.headers });
        res.end(answer.text ?? JSON.stringify(answer.status === 200
          ? { jsonrpc: '2.0', id, result: answer.result }
          : { jsonrpc: '2.0', id, error: { code: -32005, message: 'rate limited' } }));
      });
    });
    await new Promise<void>((ready) => srv.listen(0, '127.0.0.1', ready));
    const publicClient = createPublicClient({
      chain: giwaSepolia,
      transport: http(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`, transport),
    });
    const close = async () => { srv.closeAllConnections(); await new Promise((done) => srv.close(done)); };
    return { client: { publicClient }, times, close };
  }

  it("ends the wait at once on an RPC URL Node's fetch cannot parse (ERR_INVALID_URL)", async () => {
    // What Node's fetch throws for it (the test setup's network guard answers
    // unparsable URLs itself, so this is reproduced): a TypeError whose cause is
    // the URL parser's own error, code ERR_INVALID_URL.
    let calls = 0;
    const nodeFetchOnInvalidUrl = async (input: unknown) => {
      calls++;
      try {
        new globalThis.URL(String(input));
      } catch (cause) {
        throw new TypeError(`Failed to parse URL from ${String(input)}`, { cause });
      }
      throw new Error('expected an invalid URL');
    };
    const publicClient = createPublicClient({
      chain: giwaSepolia,
      transport: http('ht!tp://not-a-url', { fetchFn: nodeFetchOnInvalidUrl as typeof fetch }),
    });
    await expect(waitForBlockSealed({ publicClient }, 5n, { timeoutMs: 3_000, pollIntervalMs: 10 })).rejects.toBeDefined();
    expect(calls).toBe(1);
  });

  it.each([
    ['as Headers', new Headers({ 'Retry-After': '1' })],
    ['as a plain object', { 'retry-after': '1' }],
    ['as a plain object with the header name capitalized', { 'Retry-After': '1' }],
    ['as a plain object with the header name in another case', { 'Retry-after': '1' }],
  ])("waits for a custom() provider's Retry-After (%s) before looking again", async (_, headers) => {
    const times: number[] = [];
    const publicClient = createPublicClient({
      chain: giwaSepolia,
      transport: custom({
        request: async () => {
          times.push(Date.now());
          if (times.length === 1) throw Object.assign(new Error('too many requests'), { status: 429, headers });
          return '0x5';
        },
      }, { retryCount: 0 }),
    });
    await expect(waitForBlockSealed({ publicClient }, 5n, { timeoutMs: 3_000, pollIntervalMs: 10 })).resolves.toBe(true);
    expect(times).toHaveLength(2);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(950);
  });

  it("throws a custom() provider's 429 at once when its Retry-After is past the deadline", async () => {
    let calls = 0;
    const publicClient = createPublicClient({
      chain: giwaSepolia,
      transport: custom({
        request: async () => {
          calls++;
          throw Object.assign(new Error('too many requests'), { status: 429, headers: { 'Retry-after': '30' } });
        },
      }, { retryCount: 0 }),
    });
    const started = Date.now();
    await expect(waitForBlockSealed({ publicClient }, 5n, { timeoutMs: 3_000, pollIntervalMs: 10 })).rejects.toBeDefined();
    expect(calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it.each([
    ['a configuration error (DOMException SyntaxError) ends the wait at once', () => new DOMException("Failed to parse URL from ht!tp://x", 'SyntaxError'), 1, 'rejects'],
    ['a dropped connection (TypeError: fetch failed) is looked up again', () => new TypeError('fetch failed'), 2, 'resolves'],
  ] as const)("over viem's http({ fetchFn }): %s", async (_, error, calls, outcome) => {
    // viem wraps what fetchFn throws in an HttpRequestError with no status.
    let n = 0;
    const publicClient = createPublicClient({
      chain: giwaSepolia,
      transport: http('http://rpc.test', {
        fetchFn: async (_input: unknown, init?: RequestInit) => {
          if (++n === 1) throw error();
          const { id } = JSON.parse(String(init?.body));
          return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: '0x5' }), { headers: { 'content-type': 'application/json' } });
        },
      }),
    });
    const run = waitForBlockSealed({ publicClient }, 5n, { timeoutMs: 2_000, pollIntervalMs: 10 });
    if (outcome === 'rejects') await expect(run).rejects.toBeDefined();
    else await expect(run).resolves.toBe(true);
    expect(n).toBe(calls);
  });

  it.each([
    ['a JSON-RPC error body', undefined],
    ['a plain-text body', 'Too Many Requests'],
  ])("waits for a 429's Retry-After before looking again (%s)", async (_, text) => {
    const rpc = await headServer([{ status: 429, headers: { 'Retry-After': '1' }, text }, { status: 200, result: '0x5' }]);
    try {
      await expect(waitForBlockSealed(rpc.client, 5n, { timeoutMs: 3_000, pollIntervalMs: 50 })).resolves.toBe(true);
      expect(rpc.times).toHaveLength(2);
      expect(rpc.times[1] - rpc.times[0]).toBeGreaterThanOrEqual(950);
    } finally {
      await rpc.close();
    }
  });

  it("throws the 429 at once even with viem's default retries on the transport", async () => {
    // viem would wait the 30s itself, past the 5s deadline, and the 429 would
    // never reach this loop: the wait would just end as "not sealed".
    const rpc = await headServer([{ status: 429, headers: { 'Retry-After': '30' } }], {});
    try {
      const started = Date.now();
      await expect(waitForBlockSealed(rpc.client, 5n, { timeoutMs: 3_000, pollIntervalMs: 50 })).rejects.toMatchObject({ code: -32005 });
      expect(rpc.times).toHaveLength(1);
      expect(Date.now() - started).toBeLessThan(1_000);
    } finally {
      await rpc.close();
    }
  });

  it("throws the 429 at once when its Retry-After is past the deadline", async () => {
    const rpc = await headServer([{ status: 429, headers: { 'Retry-After': '30' } }]);
    try {
      const started = Date.now();
      await expect(waitForBlockSealed(rpc.client, 5n, { timeoutMs: 3_000, pollIntervalMs: 50 })).rejects.toMatchObject({ code: -32005 });
      expect(rpc.times).toHaveLength(1);
      expect(Date.now() - started).toBeLessThan(1_000);
    } finally {
      await rpc.close();
    }
  });

  it('returns false at the deadline when an earlier failure was followed by an answer', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const client = createMockReadClient({
      eth_blockNumber: () => {
        if (++calls === 1) throw rateLimited();
        return '0x3';
      },
    });
    const run = waitForBlockSealed(client, 5n, { timeoutMs: 1_000, pollIntervalMs: 250 });
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(run).resolves.toBe(false);
  });

  it('returns false when the timeout elapses first', async () => {
    vi.useFakeTimers();
    const client = createMockReadClient({ eth_blockNumber: () => '0x3' });

    const run = waitForBlockSealed(client, 5n, { timeoutMs: 1_000, pollIntervalMs: 250 });
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(run).resolves.toBe(false);
  });

  it('does not let a slow RPC response stretch the wait past the deadline', async () => {
    vi.useFakeTimers();
    // The answer would be "sealed", but it arrives after the deadline.
    const client = createMockReadClient({
      eth_blockNumber: () => new Promise((resolve) => setTimeout(() => resolve('0x5'), 10_000)),
    });

    const run = waitForBlockSealed(client, 5n, { timeoutMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(run).resolves.toBe(false);
  });
});

describe('waitForReceipt', () => {
  /** Receipt as viem returns it from waitForTransactionReceipt (formatted). */
  function formatted(overrides: Partial<TransactionReceipt>): TransactionReceipt {
    return {
      transactionHash: TX_HASH, blockHash: SEALED_HASH, blockNumber: 5n, status: 'success',
      ...overrides,
    } as TransactionReceipt;
  }

  describe('on a preconfirmation chain', () => {
    it('gets the receipt by polling directly, without waiting for a new block', async () => {
      // eth_blockNumber never moves: viem's waiter, which re-checks only when it
      // does, would not see this receipt until the next block.
      let polls = 0;
      const blockNumber = vi.fn(() => '0x5');
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({
          eth_blockNumber: blockNumber,
          eth_getTransactionByHash: () => null,
          eth_getTransactionReceipt: () => (++polls >= 4 ? receipt() : null),
        }),
      });
      const viemWait = spyOnReceiptWaiter(publicClient);

      const started = Date.now();
      const result = await waitForReceipt(publicClient, TX_HASH);

      expect(result.transactionHash).toBe(TX_HASH);
      expect(Date.now() - started).toBeLessThan(2_000);
      // viem's waiter ran alongside and is cancelled once the result is in.
      const [{ signal }] = viemWait.mock.calls[0] as [{ signal: AbortSignal }];
      expect(signal.aborted).toBe(true);
      const callsAtReturn = blockNumber.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(blockNumber.mock.calls.length).toBe(callsAtReturn);
    });

    it("uses viem's receipt when the direct poll finds nothing", async () => {
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({ eth_getTransactionReceipt: () => null }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(formatted({})), 400)),
      );

      const result = await waitForReceipt(publicClient, TX_HASH, { directPollMs: 300, timeoutMs: 5_000 });
      expect(result.transactionHash).toBe(TX_HASH);
    });

    it("keeps viem's path running when the direct poll's RPC fails, instead of failing", async () => {
      // A transient error on one path must not turn a sent transfer into a failure.
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({ eth_getTransactionReceipt: () => { throw new Error('upstream'); } }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(formatted({})), 300)),
      );

      await expect(waitForReceipt(publicClient, TX_HASH)).resolves.toMatchObject({ transactionHash: TX_HASH });
    });

    it("stops the direct poll at once when viem's waiter finishes first", async () => {
      // The direct RPC never answers. Once viem has the receipt, nothing of the
      // poll may stay pending — a live timer keeps the CLI process from exiting.
      vi.useFakeTimers();
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({ eth_getTransactionReceipt: () => new Promise(() => {}) }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(formatted({})), 300)),
      );

      const run = waitForReceipt(publicClient, TX_HASH);
      await vi.advanceTimersByTimeAsync(300);
      await expect(run).resolves.toMatchObject({ transactionHash: TX_HASH });
      expect(vi.getTimerCount()).toBe(0);
    });

    it("cancels the direct poll's HTTP request when viem's waiter finishes first", async () => {
      // A real HTTP transport against a local server that never answers the
      // receipt request: once viem has the receipt, that request must be
      // aborted, not left to run until the transport's own timeout.
      const closed = new Promise<void>((resolveClosed) => {
        server = createServer((req, res) => {
          req.on('close', () => { if (!res.writableEnded) resolveClosed(); });
        });
      });
      await new Promise<void>((ready) => server!.listen(0, '127.0.0.1', ready));
      const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
      const publicClient = createPublicClient({ chain: giwaSepoliaPreconf, transport: http(url, { retryCount: 0 }) });
      spyOnReceiptWaiter(publicClient).mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(formatted({})), 300)),
      );

      await expect(waitForReceipt(publicClient, TX_HASH)).resolves.toMatchObject({ transactionHash: TX_HASH });
      await expect(Promise.race([
        closed.then(() => 'aborted'),
        new Promise((resolve) => setTimeout(() => resolve('still open'), 1_000)),
      ])).resolves.toBe('aborted');
    });

    it('follows a replacement that seals while the direct poll is still running', async () => {
      // The original disappears from the node; only viem, started right after
      // sending, still knows its sender and nonce.
      const REPLACEMENT = ('0x' + 'ee'.repeat(32)) as Hash;
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        // The replacement's block is sealed.
        transport: createMockTransport({ eth_getTransactionReceipt: () => null, eth_getBlockByHash: () => block(SEALED_HASH) }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation(
        (args) => new Promise((resolve) => setTimeout(() => {
          const replacementReceipt = formatted({ transactionHash: REPLACEMENT });
          (args as { onReplaced?: (info: unknown) => void }).onReplaced?.({
            reason: 'cancelled', transaction: { hash: REPLACEMENT }, transactionReceipt: replacementReceipt,
          });
          resolve(replacementReceipt);
        }, 300)),
      );

      await expect(waitForReceipt(publicClient, TX_HASH)).rejects.toMatchObject({ code: GIWAErrorCode.TX_REPLACED });
    });

    it('does not let a slow receipt request hold the direct window open', async () => {
      vi.useFakeTimers();
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({
          eth_getTransactionReceipt: () => new Promise((resolve) => setTimeout(() => resolve(receipt()), 10_000)),
        }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(formatted({ blockNumber: 6n })), 2_000)),
      );

      const run = waitForReceipt(publicClient, TX_HASH, { directPollMs: 1_000 });
      await vi.advanceTimersByTimeAsync(2_500);
      // The direct poll gave up at 1s; viem's answer at 2s is the result.
      await expect(run).resolves.toMatchObject({ blockNumber: 6n });
    });

    it("formats the direct poll's receipt with viem's default when the chain has no formatter", async () => {
      const bare = { ...giwaSepoliaPreconf, formatters: undefined };
      const publicClient = createPublicClient({
        chain: bare,
        transport: createMockTransport({ eth_getTransactionReceipt: () => receipt() }),
      });
      spyOnReceiptWaiter(publicClient).mockReturnValue(new Promise(() => {}));
      const result = await waitForReceipt(publicClient, TX_HASH);
      expect(result.blockNumber).toBe(5n); // hex decoded: formatted, not raw
    });

    it.each([
      ['another transaction', () => ({ ...receipt(), transactionHash: '0x' + 'ef'.repeat(32) })],
      ['no block hash', () => ({ ...receipt(), blockHash: null })],
      ['an unknown status', () => ({ ...receipt(), status: 'ok' })],
    ])('does not take a direct receipt for %s; viem keeps waiting', async (_label, bad) => {
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({ eth_getTransactionReceipt: bad }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(formatted({ blockNumber: 7n })), 300)),
      );
      await expect(waitForReceipt(publicClient, TX_HASH)).resolves.toMatchObject({ blockNumber: 7n });
    });

    it('ignores a direct response that arrives after the window, even if the transport ignored the cancel', async () => {
      vi.useFakeTimers();
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        // Answers at 1.1s, past the 1s window, whatever the signal says.
        transport: createMockTransport({
          eth_getTransactionReceipt: () => new Promise((resolve) => setTimeout(() => resolve(receipt()), 1_100)),
        }),
      });
      // Unlike custom(), a real transport would honour the abort; this one does not.
      const request = publicClient.request.bind(publicClient);
      vi.spyOn(publicClient, 'request').mockImplementation((args) => request(args as never) as never);
      spyOnReceiptWaiter(publicClient).mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(formatted({ blockNumber: 6n })), 2_000)),
      );

      const run = waitForReceipt(publicClient, TX_HASH, { directPollMs: 1_000 });
      await vi.advanceTimersByTimeAsync(2_500);
      await expect(run).resolves.toMatchObject({ blockNumber: 6n });
    });

    it('lets a replacement viem has seen win over a preconfirmed receipt of the original', async () => {
      const REPLACEMENT = ('0x' + 'ee'.repeat(32)) as Hash;
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({
          eth_getTransactionReceipt: () => new Promise((resolve) => setTimeout(() => resolve(receipt()), 300)),
          eth_getBlockByHash: () => block(SEALED_HASH),
        }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation((args) => {
        // The cancel is seen at 100ms; viem's own receipt never arrives.
        setTimeout(() => (args as { onReplaced?: (info: unknown) => void }).onReplaced?.({
          reason: 'cancelled', transaction: { hash: REPLACEMENT }, transactionReceipt: formatted({ transactionHash: REPLACEMENT }),
        }), 100);
        return new Promise(() => {});
      });

      await expect(waitForReceipt(publicClient, TX_HASH)).rejects.toMatchObject({ code: GIWAErrorCode.TX_REPLACED });
    });

    it('stops honouring the direct poll when the caller aborts its transport signal', async () => {
      // http(url, { fetchOptions: { signal } }): the per-request signal must not
      // drop the caller's.
      const closed = new Promise<void>((resolveClosed) => {
        server = createServer((req, res) => {
          req.on('close', () => { if (!res.writableEnded) resolveClosed(); });
        });
      });
      await new Promise<void>((ready) => server!.listen(0, '127.0.0.1', ready));
      const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
      const caller = new AbortController();
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: http(url, { retryCount: 0, fetchOptions: { signal: caller.signal } }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation(
        () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('gave up')), 800)),
      );

      const run = waitForReceipt(publicClient, TX_HASH).catch((e) => e);
      setTimeout(() => caller.abort(), 100);
      await expect(Promise.race([
        closed.then(() => 'aborted'),
        new Promise((resolve) => setTimeout(() => resolve('still open'), 600)),
      ])).resolves.toBe('aborted');
      await expect(run).resolves.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    });

    it('ignores a replacement whose receipt does not check out, and takes the original that ran', async () => {
      // A bad "cancelled" report must not turn a transfer that ran into
      // TX_REPLACED — the caller would resend it.
      const REPLACEMENT = ('0x' + 'ee'.repeat(32)) as Hash;
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({
          eth_getTransactionReceipt: () => new Promise((resolve) => setTimeout(() => resolve(receipt()), 300)),
        }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation((args) => {
        setTimeout(() => (args as { onReplaced?: (info: unknown) => void }).onReplaced?.({
          reason: 'cancelled',
          transaction: { hash: REPLACEMENT },
          // The receipt handed over is not the replacement's.
          transactionReceipt: formatted({ transactionHash: ('0x' + 'ab'.repeat(32)) as Hash }),
        }), 100);
        return new Promise(() => {});
      });
      await expect(waitForReceipt(publicClient, TX_HASH)).resolves.toMatchObject({ transactionHash: TX_HASH });
    });

    it("keeps waiting for the direct poll when viem's receipt is for another transaction", async () => {
      // viem answers first with the wrong receipt; the direct poll brings the right
      // one shortly after. The bad answer must not end the wait.
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({
          eth_getTransactionReceipt: () => new Promise((resolve) => setTimeout(() => resolve(receipt()), 300)),
        }),
      });
      spyOnReceiptWaiter(publicClient)
        .mockResolvedValue(formatted({ transactionHash: ('0x' + 'ef'.repeat(32)) as Hash }));
      await expect(waitForReceipt(publicClient, TX_HASH)).resolves.toMatchObject({ transactionHash: TX_HASH });
    });

    it('is TX_NOT_CONFIRMED only when both paths fail', async () => {
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({ eth_getTransactionReceipt: () => { throw new Error('upstream'); } }),
      });
      spyOnReceiptWaiter(publicClient).mockRejectedValue(new Error('upstream'));
      await expect(waitForReceipt(publicClient, TX_HASH)).rejects.toMatchObject({
        code: GIWAErrorCode.TX_NOT_CONFIRMED, details: { hash: TX_HASH },
      });
    });
  });

  it.each([
    ['another transaction', { transactionHash: ('0x' + 'ef'.repeat(32)) as Hash }],
    ['no block hash', { blockHash: undefined }],
  ])("does not take viem's receipt for %s either", async (_label, bad) => {
    // viem formats whatever the RPC returns; that is not validation.
    const publicClient = createPublicClient({ chain: giwaSepolia, transport: createMockTransport({}) });
    spyOnReceiptWaiter(publicClient).mockResolvedValue(formatted(bad as never));
    await expect(waitForReceipt(publicClient, TX_HASH)).rejects.toMatchObject({
      code: GIWAErrorCode.TX_NOT_CONFIRMED,
      details: { hash: TX_HASH },
    });
  });

  it("uses viem's waiter on other chains, with the timeout, a replacement hook, and a signal", async () => {
    const publicClient = createPublicClient({ chain: giwaSepolia, transport: createMockTransport({}) });
    const viemWait = spyOnReceiptWaiter(publicClient).mockResolvedValue(formatted({}));

    await waitForReceipt(publicClient, TX_HASH);

    const [args] = viemWait.mock.calls[0] as [{ hash: Hash; timeout: number; onReplaced: unknown; signal: AbortSignal }];
    expect(args.hash).toBe(TX_HASH);
    expect(args.timeout).toBeGreaterThan(179_000);
    expect(args.onReplaced).toBeTypeOf('function');
    expect(args.signal).toBeInstanceOf(AbortSignal);
  });

  describe('a replaced transaction', () => {
    const REPLACEMENT = ('0x' + 'ee'.repeat(32)) as Hash;

    function replacedWith(reason: 'repriced' | 'cancelled' | 'replaced', { replacementSealed = true } = {}) {
      const publicClient = createPublicClient({
        chain: giwaSepolia,
        transport: createMockTransport({
          eth_getBlockByHash: () => (replacementSealed ? block(SEALED_HASH) : null),
          eth_getTransactionReceipt: () => ({ ...receipt(), transactionHash: REPLACEMENT, blockHash: PROVISIONAL_HASH }),
        }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation(async (args) => {
        const replacementReceipt = formatted({ transactionHash: REPLACEMENT });
        (args as { onReplaced?: (info: unknown) => void }).onReplaced?.({
          reason, transaction: { hash: REPLACEMENT }, transactionReceipt: replacementReceipt,
        });
        return replacementReceipt;
      });
      return publicClient;
    }

    it('finds a speed-up of a transaction this SDK signed even when the node never returns the original', async () => {
      // A forwarding node does not keep the original; viem then has only its hash
      // to go by — unless the SDK tells it the sender and nonce it signed.
      const TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
      const account = createLocalAccount({ privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' });
      let height = 5;
      const answers: Record<string, (params: unknown[]) => unknown> = {
        eth_chainId: () => '0x' + giwaSepolia.id.toString(16),
        eth_getTransactionCount: () => '0x7',
        eth_maxPriorityFeePerGas: () => '0x1',
        eth_estimateGas: () => '0x5208',
        eth_gasPrice: () => '0x1',
        eth_blockNumber: () => '0x' + (height++).toString(16),
        eth_getBlockByNumber: () => block(SEALED_HASH),
        eth_sendRawTransaction: ([raw]) => keccak256(raw as `0x${string}`),
        eth_getTransactionByHash: () => null,
        eth_getTransactionReceipt: ([hash]) => (hash === REPLACEMENT ? { ...receipt(), transactionHash: REPLACEMENT, to: TO.toLowerCase() } : null),
        eth_getTransactionBySenderAndNonce: ([sender, nonce]) => (
          String(sender).toLowerCase() === account.address.toLowerCase() && nonce === '0x7'
            ? {
              hash: REPLACEMENT, from: account.address.toLowerCase(), to: TO.toLowerCase(), value: '0x1', input: '0x',
              nonce: '0x7', gas: '0x5208', gasPrice: '0x5', maxFeePerGas: '0x5', maxPriorityFeePerGas: '0x5',
              type: '0x2', chainId: '0x' + giwaSepolia.id.toString(16), blockHash: SEALED_HASH, blockNumber: '0x5',
              transactionIndex: '0x0', v: '0x0', r: '0x1', s: '0x1', yParity: '0x0', accessList: [],
            }
            : null
        ),
      };
      const client = createGIWAClient({
        account,
        transport: custom({
          request: async ({ method, params }: { method: string; params?: unknown[] }) => {
            const answer = answers[method];
            if (!answer) throw Object.assign(new Error(`The method ${method} does not exist`), { code: -32601 });
            return answer(params ?? []);
          },
        }),
      });
      const result = await transferEth(client, { to: TO, amount: 1n });
      expect(result.hash).toBe(REPLACEMENT);
    });

    it("prefers viem's speed-up receipt over a preconfirmed receipt of the original", async () => {
      const publicClient = createPublicClient({
        chain: giwaSepoliaPreconf,
        transport: createMockTransport({
          eth_getTransactionReceipt: () => new Promise((resolve) => setTimeout(() => resolve(receipt()), 300)),
        }),
      });
      spyOnReceiptWaiter(publicClient).mockImplementation((args) => {
        setTimeout(() => (args as { onReplaced?: (info: unknown) => void }).onReplaced?.({
          reason: 'repriced', transaction: { hash: REPLACEMENT }, transactionReceipt: formatted({ transactionHash: REPLACEMENT }),
        }), 100);
        return new Promise(() => {});
      });
      await expect(waitForReceipt(publicClient, TX_HASH)).resolves.toMatchObject({ transactionHash: REPLACEMENT });
    });

    it('returns the receipt of a speed-up (repriced): it is the same request', async () => {
      await expect(waitForReceipt(replacedWith('repriced'), TX_HASH))
        .resolves.toMatchObject({ transactionHash: REPLACEMENT });
    });

    it.each(['cancelled', 'replaced'] as const)(
      'is TX_NOT_CONFIRMED, not TX_REPLACED, while the transaction that %s it is only preconfirmed',
      async (reason) => {
        // A preconfirmed replacement can vanish and the original land instead: a
        // caller told "replaced" would send again.
        await expect(waitForReceipt(replacedWith(reason, { replacementSealed: false }), TX_HASH, { sealTimeoutMs: 300 })).rejects.toMatchObject({
          code: GIWAErrorCode.TX_NOT_CONFIRMED,
          details: { hash: TX_HASH, replacementHash: REPLACEMENT, reason },
        });
      },
    );

    it("sends no receipt request for the replacement after its check gave up — not even viem's retry after a 429", async () => {
      const receiptRequests: number[] = [];
      server = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          const { id, method } = JSON.parse(body);
          if (method === 'eth_getTransactionReceipt') {
            receiptRequests.push(Date.now());
            res.writeHead(429, { 'retry-after': '1', 'content-type': 'application/json' });
            return res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 429, message: 'Too Many Requests' } }));
          }
          // The replacement's block is not sealed (its hash does not resolve).
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ jsonrpc: '2.0', id, result: null }));
        });
      });
      await new Promise<void>((ready) => server!.listen(0, '127.0.0.1', ready));
      const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
      const publicClient = createPublicClient({ chain: giwaSepolia, transport: http(url) });
      spyOnReceiptWaiter(publicClient).mockImplementation(async (args) => {
        const replacementReceipt = formatted({ transactionHash: REPLACEMENT, blockHash: PROVISIONAL_HASH });
        (args as { onReplaced?: (info: unknown) => void }).onReplaced?.({
          reason: 'cancelled', transaction: { hash: REPLACEMENT }, transactionReceipt: replacementReceipt,
        });
        return replacementReceipt;
      });
      await expect(waitForReceipt(publicClient, TX_HASH, { sealTimeoutMs: 120 })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
      const over = Date.now();
      expect(receiptRequests.length).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(receiptRequests.filter((at) => at >= over)).toEqual([]);
    });

    it.each(['cancelled', 'replaced'] as const)(
      'fails with TX_REPLACED when it was %s — the original request did not run',
      async (reason) => {
        // A cancel is a 0-ETH self-transfer with the same nonce; its receipt says
        // success, but nothing reached the original recipient.
        await expect(waitForReceipt(replacedWith(reason), TX_HASH)).rejects.toMatchObject({
          code: GIWAErrorCode.TX_REPLACED,
          details: { hash: TX_HASH, replacementHash: REPLACEMENT, reason },
        });
      },
    );
  });

  describe('an unknown outcome', () => {
    it('is TX_NOT_CONFIRMED with the hash when no receipt arrives in time', async () => {
      const publicClient = createPublicClient({ chain: giwaSepolia, transport: createMockTransport({}) });
      spyOnReceiptWaiter(publicClient)
        .mockRejectedValue(new WaitForTransactionReceiptTimeoutError({ hash: TX_HASH }));

      const error = await waitForReceipt(publicClient, TX_HASH).catch((e) => e);
      expect(error).toBeInstanceOf(GIWAError);
      expect(error).toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED, details: { hash: TX_HASH } });
      expect(error.message).toContain(TX_HASH);
      expect(error.message).toContain('Do not resend');
    });

    it('is TX_NOT_CONFIRMED when the receipt lookup fails', async () => {
      const publicClient = createPublicClient({ chain: giwaSepolia, transport: createMockTransport({}) });
      spyOnReceiptWaiter(publicClient).mockRejectedValue(new Error('upstream'));
      await expect(waitForReceipt(publicClient, TX_HASH)).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    });

    /** A local node that never has the receipt, recording when each receipt request came. */
    async function nodeWithoutReceipt(): Promise<{ url: string; receiptRequests: number[] }> {
      const receiptRequests: number[] = [];
      server = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          const { id, method } = JSON.parse(body);
          if (method === 'eth_getTransactionReceipt') receiptRequests.push(Date.now());
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'eth_blockNumber' ? '0x1' : null }));
        });
      });
      await new Promise<void>((ready) => server!.listen(0, '127.0.0.1', ready));
      return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, receiptRequests };
    }

    it("requests nothing when the caller's transport signal is already aborted", async () => {
      const { url, receiptRequests } = await nodeWithoutReceipt();
      const publicClient = createPublicClient({ chain: giwaSepoliaPreconf, transport: http(url, { fetchOptions: { signal: AbortSignal.abort() } }) });
      await expect(waitForReceipt(publicClient, TX_HASH)).rejects.toMatchObject({
        code: GIWAErrorCode.TX_NOT_CONFIRMED,
        message: expect.stringContaining('the wait was cancelled'),
      });
      expect(receiptRequests).toEqual([]);
    });

    it("ends the wait, and its requests, when the caller's transport signal aborts during it", async () => {
      const { url, receiptRequests } = await nodeWithoutReceipt();
      const caller = new AbortController();
      const publicClient = createPublicClient({ chain: giwaSepoliaPreconf, transport: http(url, { fetchOptions: { signal: caller.signal } }) });
      setTimeout(() => caller.abort(), 300);
      const started = Date.now();
      await expect(waitForReceipt(publicClient, TX_HASH)).rejects.toMatchObject({
        code: GIWAErrorCode.TX_NOT_CONFIRMED,
        message: expect.stringContaining('the wait was cancelled'),
      });
      expect(Date.now() - started).toBeLessThan(1_500);
      const over = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(receiptRequests.length).toBeGreaterThan(0);
      expect(receiptRequests.filter((at) => at > over)).toEqual([]);
    });

    it("sends no receipt request once the wait is over — not even viem's retry after a 429's Retry-After", async () => {
      // Over real HTTP: viem retries a 429 after its Retry-After. Ending the wait
      // must cancel that retry, or it goes out later and keeps the process alive.
      const receiptRequests: number[] = [];
      server = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          const { id, method } = JSON.parse(body);
          if (method === 'eth_getTransactionReceipt') {
            receiptRequests.push(Date.now());
            res.writeHead(429, { 'retry-after': '1', 'content-type': 'application/json' });
            return res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 429, message: 'Too Many Requests' } }));
          }
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'eth_blockNumber' ? '0x1' : null }));
        });
      });
      await new Promise<void>((ready) => server!.listen(0, '127.0.0.1', ready));
      const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
      const publicClient = createPublicClient({ chain: giwaSepolia, transport: http(url) });

      await expect(waitForReceipt(publicClient, TX_HASH, { timeoutMs: 300 })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
      const over = Date.now();
      expect(receiptRequests.length).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(receiptRequests.filter((at) => at >= over)).toEqual([]);
    });
  });

  describe('a reverted receipt', () => {
    function chainWith(sealedReceipt: () => unknown) {
      const publicClient = createPublicClient({
        chain: giwaSepolia,
        transport: createMockTransport({
          eth_getTransactionReceipt: sealedReceipt,
          eth_getBlockByHash: (hash) => (hash === SEALED_HASH ? block(SEALED_HASH) : null),
        }),
      });
      // viem's waiter hands back the preconfirmation: reverted, provisional hash.
      spyOnReceiptWaiter(publicClient)
        .mockResolvedValue(formatted({ status: 'reverted', blockHash: PROVISIONAL_HASH }));
      return publicClient;
    }

    it('is checked against the sealed block — which can say success', async () => {
      // Reporting the preconfirmation's revert would make a caller that retries
      // on failure send the transfer again.
      const result = await waitForReceipt(chainWith(() => receipt()), TX_HASH);
      expect(result.status).toBe('success');
      expect(result.blockHash).toBe(SEALED_HASH);
    });

    it('is returned once the sealed block confirms the revert', async () => {
      const result = await waitForReceipt(chainWith(() => ({ ...receipt(), status: '0x0' })), TX_HASH);
      expect(result.status).toBe('reverted');
      expect(result.blockHash).toBe(SEALED_HASH);
    });

    it('is taken as is when it already comes from a sealed block — no re-read that could fail', async () => {
      const publicClient = createPublicClient({
        chain: giwaSepolia,
        transport: createMockTransport({
          eth_getBlockByHash: (hash) => (hash === SEALED_HASH ? block(SEALED_HASH) : null),
          eth_getTransactionReceipt: () => { throw new Error('over rate limit'); },
        }),
      });
      spyOnReceiptWaiter(publicClient)
        .mockResolvedValue(formatted({ status: 'reverted', blockHash: SEALED_HASH }));

      await expect(waitForReceipt(publicClient, TX_HASH)).resolves.toMatchObject({ status: 'reverted', blockHash: SEALED_HASH });
    });

    it('spends one seal budget across the block check and the re-read', async () => {
      // The first block lookup hangs; the re-read must not get a fresh 5 seconds.
      vi.useFakeTimers();
      const publicClient = createPublicClient({
        chain: giwaSepolia,
        transport: createMockTransport({
          eth_getBlockByHash: () => new Promise(() => {}),
          eth_getTransactionReceipt: () => ({ ...receipt(), blockHash: PROVISIONAL_HASH, status: '0x0' }),
        }),
      });
      spyOnReceiptWaiter(publicClient)
        .mockResolvedValue(formatted({ status: 'reverted', blockHash: PROVISIONAL_HASH }));
      let outcome: unknown = 'still waiting';
      waitForReceipt(publicClient, TX_HASH, { sealTimeoutMs: 1_000 }).then(() => { outcome = 'resolved'; }, (e) => { outcome = e; });
      await vi.advanceTimersByTimeAsync(1_500);
      expect(outcome).toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    });

    it('does not take a sealed re-read that belongs to another transaction', async () => {
      const publicClient = chainWith(() => ({ ...receipt(), transactionHash: '0x' + 'ef'.repeat(32), status: '0x1' }));
      await expect(waitForReceipt(publicClient, TX_HASH)).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    });

    it('keeps looking while the sealed receipt is not served yet (not found)', async () => {
      // Between preconfirmation and seal the node can briefly return no receipt.
      let calls = 0;
      const result = await waitForReceipt(
        chainWith(() => (++calls === 1 ? null : { ...receipt(), status: '0x0' })),
        TX_HASH,
      );
      expect(result.status).toBe('reverted');
      expect(calls).toBe(2);
    });

    it('is TX_NOT_CONFIRMED when the sealed receipt lookup fails', async () => {
      await expect(waitForReceipt(chainWith(() => { throw new Error('upstream'); }), TX_HASH))
        .rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    });

    it('is TX_NOT_CONFIRMED when the sealed receipt lookup outlasts the wait', async () => {
      vi.useFakeTimers();
      const publicClient = chainWith(() => new Promise((resolve) => setTimeout(() => resolve(receipt()), 10_000)));
      const run = waitForReceipt(publicClient, TX_HASH, { sealTimeoutMs: 1_000 });
      const assertion = expect(run).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
      await vi.advanceTimersByTimeAsync(1_500);
      await assertion;
    });

    it('is TX_NOT_CONFIRMED, not a failure, when the block does not seal in time', async () => {
      const publicClient = chainWith(() => ({ ...receipt(), blockHash: PROVISIONAL_HASH, status: '0x0' }));
      await expect(waitForReceipt(publicClient, TX_HASH, { sealTimeoutMs: 300 })).rejects.toMatchObject({
        code: GIWAErrorCode.TX_NOT_CONFIRMED,
        details: { hash: TX_HASH },
      });
    });
  });

  it('returns a successful receipt as it arrives, without a block lookup', async () => {
    const blockLookup = vi.fn(() => null);
    const publicClient = createPublicClient({
      chain: giwaSepolia,
      transport: createMockTransport({
        eth_blockNumber: () => '0x5',
        eth_getTransactionReceipt: () => receipt(),
        eth_getBlockByHash: blockLookup,
      }),
    });
    await waitForReceipt(publicClient, TX_HASH);
    expect(blockLookup).not.toHaveBeenCalled();
  });
});
