import { describe, it, expect } from 'vitest';
import { BaseError, HttpRequestError, RpcRequestError } from 'viem';

import { fetchTrace, traceTransaction } from '../../../src/actions/diagnostics/trace-analyzer';
import { createMockReadClient } from '../../helpers/mock-transport';

/* ------------------------------------------------------------------ */
/*  Mock trace response matching Geth callTracer output               */
/* ------------------------------------------------------------------ */

const NESTED_TRACE = {
  type: 'CALL',
  from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
  to: '0x1234567890abcdef1234567890abcdef12345678',
  gas: '0x186a0',
  gasUsed: '0xc350',
  input: '0xabcdef12',
  output: '0x',
  calls: [
    {
      type: 'CALL',
      from: '0x1234567890abcdef1234567890abcdef12345678',
      to: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
      gas: '0xf424',
      gasUsed: '0x5208',
      input: '0x12345678',
      output: '0x',
      error: 'execution reverted',
      revertReason: 'Insufficient balance',
      calls: [
        {
          type: 'STATICCALL',
          from: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
          to: '0x0000000000000000000000000000000000000001',
          gas: '0x7d0',
          gasUsed: '0x3e8',
          input: '0x',
          output: '0x',
        },
      ],
    },
  ],
};

const TX_HASH = ('0x' + 'aa'.repeat(32)) as `0x${string}`;

/* ------------------------------------------------------------------ */
/*  fetchTrace                                                         */
/* ------------------------------------------------------------------ */

describe('fetchTrace', () => {
  it('flattens nested call tree with correct depths', async () => {
    const client = createMockReadClient({
      debug_traceTransaction: () => NESTED_TRACE,
    });

    const result = await fetchTrace(client.publicClient, TX_HASH);

    expect(result).not.toBeNull();
    expect(result!).toHaveLength(3);

    // Root call at depth 0
    expect(result![0]).toEqual({
      type: 'CALL',
      from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
      to: '0x1234567890abcdef1234567890abcdef12345678',
      gasUsed: 50000n, // 0xc350
      depth: 0,
    });

    // Child call at depth 1 with error
    expect(result![1]).toEqual({
      type: 'CALL',
      from: '0x1234567890abcdef1234567890abcdef12345678',
      to: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
      gasUsed: 21000n, // 0x5208
      depth: 1,
      error: 'execution reverted',
      revertReason: 'Insufficient balance',
    });

    // Grandchild call at depth 2
    expect(result![2]).toEqual({
      type: 'STATICCALL',
      from: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
      to: '0x0000000000000000000000000000000000000001',
      gasUsed: 1000n, // 0x3e8
      depth: 2,
    });
  });

  it('returns null on RPC error (graceful degradation)', async () => {
    const client = createMockReadClient({
      debug_traceTransaction: () => {
        throw new Error('debug namespace not enabled');
      },
    });

    const result = await fetchTrace(client.publicClient, TX_HASH);
    expect(result).toBeNull();
  });

  it('handles single-level trace (no nested calls)', async () => {
    const client = createMockReadClient({
      debug_traceTransaction: () => ({
        type: 'CALL',
        from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
        to: '0x1234567890abcdef1234567890abcdef12345678',
        gas: '0x5208',
        gasUsed: '0x5208',
        input: '0x',
        output: '0x',
      }),
    });

    const result = await fetchTrace(client.publicClient, TX_HASH);

    expect(result).not.toBeNull();
    expect(result!).toHaveLength(1);
    expect(result![0].depth).toBe(0);
    expect(result![0].gasUsed).toBe(21000n);
  });

  it('omits error/revertReason when not present in trace', async () => {
    const client = createMockReadClient({
      debug_traceTransaction: () => ({
        type: 'CALL',
        from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
        to: '0x1234567890abcdef1234567890abcdef12345678',
        gas: '0x5208',
        gasUsed: '0x5208',
        input: '0x',
        output: '0x',
      }),
    });

    const result = await fetchTrace(client.publicClient, TX_HASH);

    expect(result![0]).not.toHaveProperty('error');
    expect(result![0]).not.toHaveProperty('revertReason');
  });
});

/* ------------------------------------------------------------------ */
/*  traceTransaction — revert data and unavailability reasons          */
/* ------------------------------------------------------------------ */

const HASH = ('0x' + 'aa'.repeat(32)) as `0x${string}`;
const CUSTOM_ERROR = '0xa95362b5';

function rpcError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

describe('traceTransaction', () => {
  it("returns the failed top-level call's output as revert data", async () => {
    // Shape observed on the public GIWA RPC (op-reth): custom errors come back
    // as error "execution reverted" with the selector in `output`, no revertReason.
    const client = createMockReadClient({
      debug_traceTransaction: () => ({
        type: 'CALL', from: '0x' + '11'.repeat(20), to: '0x' + '22'.repeat(20),
        gasUsed: '0x5208', input: '0x', output: CUSTOM_ERROR, error: 'execution reverted',
      }),
    });

    const result = await traceTransaction(client.publicClient, HASH);
    expect(result.revertData).toBe(CUSTOM_ERROR);
    expect(result.calls).toHaveLength(1);
    expect(result.unavailableReason).toBeNull();
  });

  it('has no revert data when the top-level call succeeded', async () => {
    const client = createMockReadClient({ debug_traceTransaction: () => NESTED_TRACE });
    const result = await traceTransaction(client.publicClient, HASH);
    expect(result.revertData).toBeNull();
    expect(result.calls).not.toBeNull();
  });

  it("keeps an explicit empty output as '0x' — the call really returned nothing", async () => {
    const client = createMockReadClient({
      debug_traceTransaction: () => ({
        type: 'CALL', from: '0x' + '11'.repeat(20), gasUsed: '0x0', input: '0x', output: '0x', error: 'execution reverted',
      }),
    });
    expect((await traceTransaction(client.publicClient, HASH)).revertData).toBe('0x');
  });

  it.each([
    ['missing output', undefined],
    ['non-hex output', 'reverted'],
    ['an odd number of hex digits (not whole bytes)', '0x1'],
  ])('has no revert data for a failed call with %s', async (_label, output) => {
    const client = createMockReadClient({
      debug_traceTransaction: () => ({
        type: 'CALL', from: '0x' + '11'.repeat(20), gasUsed: '0x0', input: '0x', output, error: 'execution reverted',
      }),
    });
    expect((await traceTransaction(client.publicClient, HASH)).revertData).toBeNull();
  });

  it.each([
    ['-32016 over rate limit (public GIWA RPC)', () => { throw rpcError(-32016, 'over rate limit'); }],
    ['-32005 when the message says rate limit', () => { throw rpcError(-32005, 'rate limit reached, slow down'); }],
    ['a message that says so', () => { throw new Error('Too Many Requests'); }],
    // By code, whatever the wording: viem's per-second request limit, and a JSON-RPC 429 over HTTP 200.
    ['-32007 (request limit per second)', () => { throw rpcError(-32007, 'request limit reached'); }],
    ['a JSON-RPC 429', () => { throw rpcError(429, 'Your throughput limit has been exceeded'); }],
  ])('reports rate-limited for %s', async (_label, handler) => {
    const client = createMockReadClient({ debug_traceTransaction: handler });
    const result = await traceTransaction(client.publicClient, HASH);
    expect(result.calls).toBeNull();
    expect(result.unavailableReason).toBe('rate-limited');
  });

  it.each([
    ['-32601 method not found', () => { throw rpcError(-32601, 'the method debug_traceTransaction does not exist'); }],
    ['"not whitelisted" (public GIWA RPC wording)', () => { throw new Error('rpc method is not whitelisted'); }],
    ['a provider naming the method', () => { throw new Error('debug_traceTransaction is not available on your plan'); }],
    ['a disabled namespace', () => { throw new Error('the debug namespace is not enabled on this node'); }],
    ["a custom() provider's EIP-1193 4200 Unsupported Method", () => { throw rpcError(4200, 'The Provider does not support the requested method.'); }],
  ])('reports unsupported for %s', async (_label, handler) => {
    const client = createMockReadClient({ debug_traceTransaction: handler });
    expect((await traceTransaction(client.publicClient, HASH)).unavailableReason).toBe('unsupported');
  });

  it.each([
    ['-32000 historical state is not available', () => { throw rpcError(-32000, 'historical state is not available'); }],
    ['missing trie node', () => { throw rpcError(-32000, 'required historical state unavailable (reexec=128)'); }],
    ['-32005 limit exceeded (a fixed limit, not throttling)', () => { throw rpcError(-32005, 'limit exceeded'); }],
    ['viem-wrapped historical state error (request body names the method)', () => {
      throw new RpcRequestError({
        body: { method: 'debug_traceTransaction', params: [HASH, { tracer: 'callTracer' }] },
        error: { code: -32000, message: 'historical state is not available' },
        url: 'http://127.0.0.1:8545',
      });
    }],
  ])('reports failed, not unsupported, for %s — the node does serve tracing', async (_label, handler) => {
    const client = createMockReadClient({ debug_traceTransaction: handler });
    expect((await traceTransaction(client.publicClient, HASH)).unavailableReason).toBe('failed');
  });

  it("goes by the server's 429 under a wrapper that says the method is not supported", async () => {
    // The outer message names the method and says "not supported"; the response under it was a rate limit.
    const inner = new HttpRequestError({ url: 'http://127.0.0.1:8545', status: 429, body: { method: 'debug_traceTransaction' } });
    const client = createMockReadClient({
      debug_traceTransaction: () => { throw new BaseError('debug_traceTransaction is not supported right now', { cause: inner }); },
    });
    expect((await traceTransaction(client.publicClient, HASH)).unavailableReason).toBe('rate-limited');
  });

  it('keeps the top-level frame, to check it is the transaction traced', async () => {
    const client = createMockReadClient({
      debug_traceTransaction: () => ({ type: 'CALL', from: '0x' + '11'.repeat(20), to: '0x' + '22'.repeat(20), gasUsed: '0x0', input: '0xabcd', error: 'execution reverted', output: '0x' }),
    });
    expect((await traceTransaction(client.publicClient, HASH)).root).toEqual({ type: 'CALL', from: '0x' + '11'.repeat(20), to: '0x' + '22'.repeat(20), input: '0xabcd' });
  });

  it('reports failed for any other error', async () => {
    const client = createMockReadClient({
      debug_traceTransaction: () => { throw new Error('upstream timeout'); },
    });
    expect((await traceTransaction(client.publicClient, HASH)).unavailableReason).toBe('failed');
  });
});
