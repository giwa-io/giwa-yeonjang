import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPublicClient, encodeErrorResult, http, parseAbi } from 'viem';
import type { Hash, PublicClient } from 'viem';
import { giwaSepolia } from 'viem/chains';

import { extractRevertData, decodeRevertData, replayRevert } from '../../../src/actions/diagnostics/revert-decoder';
import { BlockNotCanonicalError, BlockUnconfirmedError } from '../../../src/actions/diagnostics/pinned-block';
import { createMockReadClient, mockBlockResponse } from '../../helpers/mock-transport';

/* ------------------------------------------------------------------ */
/*  Encode helpers — we build real ABI-encoded revert data for tests  */
/* ------------------------------------------------------------------ */

/** Error(string) revert data for "Insufficient balance" */
const ERROR_STRING_DATA = encodeErrorResult({
  abi: [{ type: 'error', name: 'Error', inputs: [{ name: 'message', type: 'string' }] }],
  errorName: 'Error',
  args: ['Insufficient balance'],
});

/** Panic(uint256) revert data for 0x11 (overflow) */
const PANIC_DATA = encodeErrorResult({
  abi: [{ type: 'error', name: 'Panic', inputs: [{ name: 'code', type: 'uint256' }] }],
  errorName: 'Panic',
  args: [0x11n],
});

/** Custom error: InsufficientAllowance(address,address,uint256) */
const CUSTOM_ERROR_ABI = [
  {
    type: 'error' as const,
    name: 'InsufficientAllowance',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'allowance', type: 'uint256' },
      { name: 'needed', type: 'uint256' },
    ],
  },
] as const;

const CUSTOM_ERROR_DATA = encodeErrorResult({
  abi: CUSTOM_ERROR_ABI,
  errorName: 'InsufficientAllowance',
  args: ['0x1234567890abcdef1234567890abcdef12345678', 100n, 200n],
});

/* ------------------------------------------------------------------ */
/*  extractRevertData                                                  */
/* ------------------------------------------------------------------ */

describe('extractRevertData', () => {
  const baseTx = {
    from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as `0x${string}`,
    to: '0x1234567890abcdef1234567890abcdef12345678' as `0x${string}`,
    data: '0xabcdef12' as `0x${string}`,
    value: 0n,
    gas: 100000n,
    blockNumber: 42n,
  };

  it('returns revert data on eth_call failure', async () => {
    const client = createMockReadClient({
      eth_call: () => {
        throw {
          details: 'execution reverted',
          walk() {
            return this;
          },
          data: { data: ERROR_STRING_DATA },
        };
      },
    });

    const result = await extractRevertData(client.publicClient, baseTx);
    expect(result).toBe(ERROR_STRING_DATA);
  });

  it('returns null when call succeeds (no revert)', async () => {
    const client = createMockReadClient({
      eth_call: () => '0x',
    });

    const result = await extractRevertData(client.publicClient, baseTx);
    expect(result).toBeNull();
  });

  it('returns null when to is null (contract creation)', async () => {
    const client = createMockReadClient();
    const result = await extractRevertData(client.publicClient, { ...baseTx, to: null });
    expect(result).toBeNull();
  });

  it('returns null on non-BaseError exception', async () => {
    const client = createMockReadClient({
      eth_call: () => {
        throw new TypeError('unexpected');
      },
    });

    const result = await extractRevertData(client.publicClient, baseTx);
    expect(result).toBeNull();
  });

  it('handles empty revert data (0x)', async () => {
    const client = createMockReadClient({
      eth_call: () => {
        throw {
          details: 'execution reverted',
          walk() {
            return this;
          },
          data: { data: '0x' },
        };
      },
    });

    const result = await extractRevertData(client.publicClient, baseTx);
    expect(result).toBe('0x');
  });

  it('returns null when BaseError has no data field on walked error', async () => {
    const client = createMockReadClient({
      eth_call: () => {
        throw {
          details: 'execution reverted',
          walk() { return this; },
          // no `data` field at all
        };
      },
    });

    const result = await extractRevertData(client.publicClient, baseTx);
    expect(result).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/*  extractRevertData — block-pinned replay over a real HTTP JSON-RPC  */
/* ------------------------------------------------------------------ */

describe('extractRevertData pinned to the block hash', () => {
  // The nodes' own error answers, so viem builds the error chain it really
  // builds: a revert from a node vs. a block it does not have.
  const BLOCK = ('0x' + 'bb'.repeat(32)) as Hash;
  const tx = {
    from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as `0x${string}`,
    to: '0x1234567890abcdef1234567890abcdef12345678' as `0x${string}`,
    data: '0xabcdef12' as `0x${string}`,
    value: 0n,
    gas: 100000n,
    blockNumber: 42n,
    blockHash: BLOCK,
  };
  const reason = (text: string) => encodeErrorResult({
    abi: [{ type: 'error', name: 'Error', inputs: [{ name: 'message', type: 'string' }] }],
    errorName: 'Error',
    args: [text],
  });

  const notFound = { error: { code: -32001, message: `block not found: canonical hash ${BLOCK}` } };
  const OTHER = ('0x' + 'cc'.repeat(32)) as Hash;

  let server: Server;
  let client: PublicClient;
  let url: string;
  /** Answer to each eth_call, given its block parameter. */
  let onCall: (block: unknown) => { result?: unknown; error?: unknown };
  /** Hash of the block at the height on each lookup (the last one repeats), or null when the node has none. */
  let atHeight: Array<Hash | null>;
  let calls: unknown[];
  let heightLookups: number;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const { id, method, params } = JSON.parse(body);
        let answer: { result?: unknown; error?: unknown } = { result: null };
        if (method === 'eth_call') {
          calls.push(params[1]);
          answer = onCall(params[1]);
        } else if (method === 'eth_getBlockByNumber') {
          const hash = atHeight[Math.min(heightLookups++, atHeight.length - 1)];
          answer = { result: hash ? { ...mockBlockResponse(hash), number: '0x2a' } : null };
        } else if (method === 'eth_chainId') {
          answer = { result: '0x164ae' };
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id, ...answer }));
      });
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    client = createPublicClient({ chain: giwaSepolia, transport: http(url, { retryCount: 0 }) });
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  const reset = (call: typeof onCall, ...height: Array<Hash | null>) => {
    onCall = call;
    atHeight = height.length ? height : [BLOCK];
    calls = [];
    heightLookups = 0;
  };

  it.each([
    ['a revert with data', () => ({ error: { code: 3, message: 'execution reverted: no', data: reason('no') } }), { kind: 'reverted', data: reason('no') }],
    ['a revert without data', () => ({ error: { code: 3, message: 'execution reverted' } }), { kind: 'reverted', data: null }],
    ['a call that does not revert', () => ({ result: '0x' }), { kind: 'not-reverted' }],
    ['a refused block-hash parameter (-32602)', () => ({ error: { code: -32602, message: 'invalid argument 1' } }), { kind: 'unread' }],
    ['a rate limit', () => ({ error: { code: -32016, message: 'over rate limit' } }), { kind: 'unread' }],
  ])('tells apart what the replay showed: %s', async (_, call, outcome) => {
    reset(call);
    await expect(replayRevert(client, tx)).resolves.toEqual(outcome);
  });

  it.each([
    ['an RPC error that carries hex data', () => ({ error: { code: -32603, message: 'internal error', data: '0xdeadbeef' } })],
    ['a block error that carries hex data', () => ({ error: { code: -32001, message: `block not found: canonical hash ${BLOCK}`, data: '0xdeadbeef' } })],
  ])('takes no revert data from %s — only the answer that it reverted counts', async (_, call) => {
    reset(call);
    await expect(replayRevert(client, tx)).resolves.toEqual({ kind: 'unread' });
  });

  it('keeps a revert whose data is not whole bytes (odd hex) as a revert without data', async () => {
    reset(() => ({ error: { code: 3, message: 'execution reverted', data: '0x123' } }));
    await expect(replayRevert(client, tx)).resolves.toEqual({ kind: 'reverted', data: null });
  });

  it('diagnoses an OffchainLookup revert as it came, without following it (no CCIP Read)', async () => {
    // viem's call would fetch the URL; the test-wide network guard would then fail this test.
    const data = encodeErrorResult({
      abi: parseAbi(['error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)']),
      errorName: 'OffchainLookup',
      args: [tx.to, ['https://ccip.example.com/{sender}/{data}'], '0x', '0x12345678', '0x'],
    });
    reset(() => ({ error: { code: 3, message: 'execution reverted', data } }));
    const ccipClient = createPublicClient({ chain: giwaSepolia, transport: http(url, { retryCount: 0 }), ccipRead: {} });
    await expect(replayRevert(ccipClient, tx)).resolves.toEqual({ kind: 'reverted', data });
  });

  it('is unread for a contract creation: there is no address to call', async () => {
    reset(() => ({ result: '0x' }));
    await expect(replayRevert(client, { ...tx, to: null })).resolves.toEqual({ kind: 'unread' });
    expect(calls).toEqual([]);
  });

  it("keeps an op-reth revert whose reason mentions 'not canonical'", async () => {
    const data = reason('Asset reference is not canonical');
    reset(() => ({ error: { code: 3, message: 'execution reverted: Asset reference is not canonical', data } }));
    await expect(extractRevertData(client, tx)).resolves.toBe(data);
    expect(heightLookups).toBe(0);
  });

  it('is no revert data for a revert without data, not a block error', async () => {
    reset(() => ({ error: { code: 3, message: 'execution reverted' } }));
    await expect(extractRevertData(client, tx)).resolves.toBeNull();
    expect(heightLookups).toBe(0);
  });

  it("is a replaced block on Geth's 'hash is not currently canonical'", async () => {
    reset(() => ({ error: { code: -32000, message: 'hash is not currently canonical' } }));
    await expect(extractRevertData(client, tx)).rejects.toBeInstanceOf(BlockNotCanonicalError);
  });

  it("is a replaced block when op-reth does not find it and another block is at its height", async () => {
    reset(() => notFound, OTHER);
    await expect(extractRevertData(client, tx)).rejects.toBeInstanceOf(BlockNotCanonicalError);
    expect(heightLookups).toBe(1);
  });

  it('retries once, still pinned to the block, when the block not found by hash is still the one there', async () => {
    // A load-balanced RPC whose node answering the call did not have the block yet.
    const data = reason('Insufficient balance');
    reset(() => (calls.length === 1 ? notFound : { error: { code: 3, message: 'execution reverted: Insufficient balance', data } }));
    await expect(extractRevertData(client, tx)).resolves.toBe(data);
    // Never at the height: a block replacing it in between would answer that.
    const pinned = { blockHash: BLOCK, requireCanonical: true };
    expect(calls).toEqual([pinned, pinned]);
  });

  it('is a replaced block when it is replaced between the height check and the retry', async () => {
    reset(() => notFound, BLOCK, OTHER);
    await expect(extractRevertData(client, tx)).rejects.toBeInstanceOf(BlockNotCanonicalError);
    expect(calls).toHaveLength(2);
  });

  it('is no revert data when the retry still does not find the block at its height', async () => {
    reset(() => notFound);
    await expect(extractRevertData(client, tx)).resolves.toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("is BlockUnconfirmedError when Geth does not find the block and has nothing at its height", async () => {
    // The head rolled back past it and nothing replaces it yet: the caller checks
    // the receipt. No retry — nothing confirms the block is still there.
    reset(() => ({ error: { code: -32000, message: 'header for hash not found' } }), null);
    await expect(extractRevertData(client, tx)).rejects.toBeInstanceOf(BlockUnconfirmedError);
    expect(heightLookups).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it('is no revert data when the replay fails for another reason', async () => {
    reset(() => ({ error: { code: -32005, message: 'rate limit exceeded' } }));
    await expect(extractRevertData(client, tx)).resolves.toBeNull();
    expect(heightLookups).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/*  decodeRevertData                                                   */
/* ------------------------------------------------------------------ */

describe('decodeRevertData', () => {
  it('decodes Error(string)', () => {
    const result = decodeRevertData(ERROR_STRING_DATA);
    expect(result).not.toBeNull();
    expect(result!.errorName).toBe('Error');
    expect(result!.args).toEqual(['Insufficient balance']);
  });

  it('decodes Panic(uint256)', () => {
    const result = decodeRevertData(PANIC_DATA);
    expect(result).not.toBeNull();
    expect(result!.errorName).toBe('Panic');
    expect(result!.args).toEqual([0x11n]);
  });

  it('decodes custom error when ABI provided', () => {
    const result = decodeRevertData(CUSTOM_ERROR_DATA, [...CUSTOM_ERROR_ABI]);
    expect(result).not.toBeNull();
    expect(result!.errorName).toBe('InsufficientAllowance');
    // viem checksums addresses during decoding
    expect(result!.args).toEqual([
      '0x1234567890AbcdEF1234567890aBcdef12345678',
      100n,
      200n,
    ]);
  });

  it('returns null on unknown selector without ABI', () => {
    // Random 4-byte selector + garbage data
    const unknownData = '0xdeadbeef0000000000000000000000000000000000000000000000000000000000000001' as `0x${string}`;
    const result = decodeRevertData(unknownData);
    expect(result).toBeNull();
  });

  it('returns null on 0x input', () => {
    const result = decodeRevertData('0x');
    expect(result).toBeNull();
  });

  it('returns null on short data (< 4 bytes)', () => {
    const result = decodeRevertData('0xab');
    expect(result).toBeNull();
  });
});
