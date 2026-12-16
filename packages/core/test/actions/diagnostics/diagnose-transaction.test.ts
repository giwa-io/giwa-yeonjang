import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Hash, Address, Hex, Abi } from 'viem';
import { encodeErrorResult, HttpRequestError, RpcRequestError } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import type { TransactionInfo } from '../../../src/actions/transaction/types';
import type { DiagnosedTransaction, GasAnalysis } from '../../../src/actions/diagnostics/types';
import { createMockReadClient, mockBlockResponse } from '../../helpers/mock-transport';

// ── Mock getTransaction at module level ───────────────────────────────────
vi.mock('../../../src/actions/transaction/get-transaction', async (importOriginal) => ({
  getTransaction: vi.fn(),
  // The real decoder: diagnosis reads the chain first, then decodes with the ABI it resolves.
  decodeTransactionInfo: (await importOriginal<typeof import('../../../src/actions/transaction/get-transaction')>()).decodeTransactionInfo,
}));

vi.mock('../../../src/actions/abi', () => ({
  resolveABI: vi.fn().mockResolvedValue(null),
}));

import { getTransaction } from '../../../src/actions/transaction/get-transaction';
import { resolveABI } from '../../../src/actions/abi';
import { diagnoseTransaction } from '../../../src/actions/diagnostics/diagnose-transaction';

/** The GIWA public RPC's rate limit as viem's HTTP transport raises it (not retried by viem). */
const rateLimited = () => new RpcRequestError({ body: { method: 'eth_blockNumber' }, error: { code: -32016, message: 'over rate limit' }, url: 'http://rpc.test' });

// ── Constants ──────────────────────────────────────────────────────────────

const MOCK_TX_HASH = ('0x' + 'aa'.repeat(32)) as Hash;
const MOCK_BLOCK_HASH = ('0x' + 'bb'.repeat(32)) as Hash;
const MOCK_FROM = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Address;
const MOCK_TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Address;

// ── Revert data samples ────────────────────────────────────────────────────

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

/** Custom error: InsufficientAllowance(address,uint256,uint256) */
const CUSTOM_ERROR_ABI: Abi = [
  {
    type: 'error' as const,
    name: 'InsufficientAllowance',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'allowance', type: 'uint256' },
      { name: 'needed', type: 'uint256' },
    ],
  },
];

const CUSTOM_ERROR_DATA = encodeErrorResult({
  abi: CUSTOM_ERROR_ABI,
  errorName: 'InsufficientAllowance',
  args: ['0x1234567890abcdef1234567890abcdef12345678', 100n, 200n],
});

// ── Mock TransactionInfo factory ───────────────────────────────────────────

function makeTxInfo(overrides: Partial<TransactionInfo> = {}): TransactionInfo {
  return {
    hash: MOCK_TX_HASH,
    from: MOCK_FROM,
    to: MOCK_TO,
    nonce: 0,
    valueWei: 0n,
    valueEth: '0',
    status: 'success',
    inclusion: 'sealed',
    blockNumber: 1n,
    blockHash: MOCK_BLOCK_HASH,
    timestamp: 1610612736n,
    datetime: '2021-01-14T08:25:36.000Z',
    gasLimit: 100000n,
    gasUsed: 21000n,
    effectiveGasPrice: 1000000000n,
    data: '0x',
    decodedCall: null,
    logs: [],
    ...overrides,
  };
}

// ── Mock receipt factory ───────────────────────────────────────────────────

function makeReceiptResponse(overrides: Record<string, unknown> = {}) {
  return {
    transactionHash: MOCK_TX_HASH,
    blockHash: MOCK_BLOCK_HASH,
    blockNumber: '0x1',
    from: MOCK_FROM.toLowerCase(),
    to: MOCK_TO.toLowerCase(),
    status: '0x1',
    gasUsed: '0x5208',
    cumulativeGasUsed: '0x5208',
    effectiveGasPrice: '0x3B9ACA00',
    contractAddress: null,
    logs: [],
    logsBloom: '0x' + '00'.repeat(256),
    transactionIndex: '0x0',
    type: '0x2',
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  // A test's own resolveABI answer must not carry into the next (restoreAllMocks
  // leaves vi.fn() mocks as they are).
  vi.mocked(resolveABI).mockReset().mockResolvedValue(null);
});

// ── Tests ──────────────────────────────────────────────────────────────────

describe('diagnoseTransaction', () => {
  // ── 1. Success TX ─────────────────────────────────────────────────────
  describe('success transaction', () => {
    it('returns failureType null, gasAnalysis populated, suggestion "Transaction succeeded."', async () => {
      const txInfo = makeTxInfo({ status: 'success' });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse(),
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.failureType).toBeNull();
      expect(result.diagnosis.reason).toBeNull();
      expect(result.diagnosis.decodedError).toBeNull();
      expect(result.diagnosis.gasAnalysis).toBeDefined();
      expect(result.diagnosis.gasAnalysis.gasUsed).toBeTypeOf('bigint');
      expect(result.diagnosis.suggestion).toBe('Transaction succeeded.');
      // Trace should be null for success TX (not traced)
      expect(result.diagnosis.trace).toBeNull();
    });
  });

  // ── 2. Reverted TX with Error(string) ─────────────────────────────────
  describe('reverted TX with Error(string)', () => {
    it('returns failureType revert, reason is the string, decodedError.errorName === Error', async () => {
      const txInfo = makeTxInfo({ status: 'reverted', data: '0xabcdef12' });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        eth_call: () => {
          throw {
            details: 'execution reverted',
            walk() { return this; },
            data: { data: ERROR_STRING_DATA },
          };
        },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.failureType).toBe('revert');
      expect(result.diagnosis.reason).toContain('Insufficient balance');
      expect(result.diagnosis.decodedError).not.toBeNull();
      expect(result.diagnosis.decodedError!.errorName).toBe('Error');
      expect(result.diagnosis.decodedError!.args).toEqual(['Insufficient balance']);
    });
  });

  // ── 3. Reverted TX with Panic(uint256) ────────────────────────────────
  describe('reverted TX with Panic(uint256)', () => {
    it('returns failureType revert, reason includes panic message', async () => {
      const txInfo = makeTxInfo({ status: 'reverted', data: '0xabcdef12' });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        eth_call: () => {
          throw {
            details: 'execution reverted',
            walk() { return this; },
            data: { data: PANIC_DATA },
          };
        },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.failureType).toBe('revert');
      expect(result.diagnosis.decodedError).not.toBeNull();
      expect(result.diagnosis.decodedError!.errorName).toBe('Panic');
      expect(result.diagnosis.decodedError!.args).toEqual([0x11n]);
    });
  });

  // ── 4. Reverted TX with custom error + provided ABI ───────────────────
  describe('reverted TX with custom error + ABI', () => {
    it('decodes with provided ABI', async () => {
      const txInfo = makeTxInfo({ status: 'reverted', data: '0xabcdef12' });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        eth_call: () => {
          throw {
            details: 'execution reverted',
            walk() { return this; },
            data: { data: CUSTOM_ERROR_DATA },
          };
        },
      });

      const result = await diagnoseTransaction(client, {
        hash: MOCK_TX_HASH,
        abi: CUSTOM_ERROR_ABI,
      });

      expect(result.diagnosis.failureType).toBe('revert');
      expect(result.diagnosis.decodedError).not.toBeNull();
      expect(result.diagnosis.decodedError!.errorName).toBe('InsufficientAllowance');
    });
  });

  // ── 5. Out-of-gas TX ──────────────────────────────────────────────────
  describe('out-of-gas TX', () => {
    it('returns failureType out-of-gas when reverted and gasUsed === gasLimit', async () => {
      // Real out-of-gas: reverted + gasUsed exactly equals gasLimit
      const txInfo = makeTxInfo({
        status: 'reverted',
        gasLimit: 100000n,
        gasUsed: 100000n,
        data: '0xabcdef12',
      });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({
          status: '0x0',
          gasUsed: '0x186A0', // 100000
        }),
        eth_call: () => {
          throw {
            details: 'execution reverted',
            walk() { return this; },
            data: { data: '0x' },
          };
        },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.failureType).toBe('out-of-gas');
      expect(result.diagnosis.gasAnalysis.isOutOfGas).toBe(true);
    });

    // All of the limit used, but the trace shows how the top-level call ended.
    const usedItAll = () => makeTxInfo({ status: 'reverted', gasLimit: 100000n, gasUsed: 100000n, data: '0xabcdef12' });
    const traced = (error: string, output: string) => createMockReadClient({
      eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', gasUsed: '0x186A0' }),
      eth_call: () => '0x' + '00'.repeat(32),
      debug_traceTransaction: () => ({
        type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed: '0x186A0', input: '0xabcdef12', output, error,
      }),
    });

    it('is a revert, not out-of-gas, when the trace shows an explicit REVERT that used exactly its limit', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(usedItAll());
      const result = await diagnoseTransaction(traced('execution reverted', ERROR_STRING_DATA), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.failureType).toBe('revert');
      expect(result.diagnosis.gasAnalysis.isOutOfGas).toBe(false);
      expect(result.diagnosis.reason).toBe('Insufficient balance');
      expect(result.diagnosis.suggestion).not.toMatch(/gas/i);
    });

    it('is a revert, not out-of-gas, when the trace shows another error (invalid opcode)', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(usedItAll());
      const result = await diagnoseTransaction(traced('invalid opcode: INVALID', '0x'), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.failureType).toBe('revert');
      expect(result.diagnosis.gasAnalysis.isOutOfGas).toBe(false);
    });

    it('is out-of-gas when the trace says so', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(usedItAll());
      const result = await diagnoseTransaction(traced('out of gas', '0x'), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.failureType).toBe('out-of-gas');
      expect(result.diagnosis.gasAnalysis.isOutOfGas).toBe(true);
    });

    it.each([
      ['used all of its gas', '0x186A0'],
      ['used part of its gas', '0x5208'],
    ])('reads "execution reverted: out of gas budget" as an explicit REVERT, not the VM out of gas, when it %s', async (_, gasUsed) => {
      vi.mocked(getTransaction).mockResolvedValueOnce({ ...usedItAll(), gasUsed: BigInt(gasUsed) });
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', gasUsed }),
        eth_call: () => '0x' + '00'.repeat(32),
        debug_traceTransaction: () => ({
          type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed, input: '0xabcdef12', output: ERROR_STRING_DATA, error: 'execution reverted: out of gas budget',
        }),
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.failureType).toBe('revert');
      expect(result.diagnosis.gasAnalysis.isOutOfGas).toBe(false);
      expect(result.diagnosis.reason).toBe('Insufficient balance');
      expect(result.diagnosis.suggestion).not.toMatch(/gas limit|split the work/i);
    });

    it.each([
      ['another input', { input: '0xdeadbeef' }],
      ['another recipient', { to: '0x' + '99'.repeat(20) }],
      ['another sender', { from: '0x' + '98'.repeat(20) }],
      ['a CREATE for a call', { type: 'CREATE' }],
    ])("leaves out a trace whose top-level frame has %s — its output and its error, gas verdict included", async (_, frame) => {
      vi.mocked(getTransaction).mockResolvedValueOnce(usedItAll());
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', gasUsed: '0x186A0' }),
        eth_call: (call) => {
          if ((call as { to?: string }).to?.toLowerCase() !== MOCK_TO.toLowerCase()) return '0x' + '00'.repeat(32);
          throw { details: 'execution reverted', walk() { return this; }, data: { data: ERROR_STRING_DATA } };
        },
        debug_traceTransaction: () => ({
          type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed: '0x186A0', input: '0xabcdef12', error: 'invalid opcode: INVALID', ...frame,
        }),
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.trace).toBeNull();
      expect(result.diagnosis.traceUnavailableReason).toBe('unverified');
      // The replay's reason, not the mismatched frame's "invalid opcode".
      expect(result.diagnosis.reason).toBe('Insufficient balance');
      expect(result.diagnosis.reasonSource).toBe('replay');
    });

    it.each([
      ['out of gas', 'out-of-gas'],
      ['invalid opcode: INVALID', 'revert'],
    ] as const)("takes the cause from a trace that ended with %s and no output — no replay to report another", async (error, failureType) => {
      // GIWA Sepolia's trace of an out-of-gas transaction omits `output`. A replay
      // on the state after the block can take another path (here: a revert with
      // "Already claimed"), which must not become this transaction's reason.
      vi.mocked(getTransaction).mockResolvedValueOnce(usedItAll());
      const calledContract: unknown[] = [];
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', gasUsed: '0x186A0' }),
        eth_call: (call) => {
          if ((call as { to?: string }).to?.toLowerCase() === MOCK_TO.toLowerCase()) {
            calledContract.push(call);
            throw { details: 'execution reverted', walk() { return this; }, data: { data: encodeErrorResult({ abi: [{ type: 'error', name: 'Error', inputs: [{ name: 'message', type: 'string' }] }], errorName: 'Error', args: ['Already claimed'] }) } };
          }
          return '0x' + '00'.repeat(32);
        },
        debug_traceTransaction: () => ({ type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed: '0x186A0', input: '0xabcdef12', error }),
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.failureType).toBe(failureType);
      expect(result.diagnosis.reason).toBe(error);
      expect(result.diagnosis.decodedError).toBeNull();
      expect(result.diagnosis.suggestion).not.toContain('--abi');
      expect(calledContract).toEqual([]);
    });
  });

  // ── 6. Pending TX ─────────────────────────────────────────────────────
  describe('pending TX', () => {
    it('throws GIWAError with code DIAG_TX_PENDING', async () => {
      const txInfo = makeTxInfo({
        status: 'pending',
        inclusion: 'pending',
        blockNumber: null,
        blockHash: null,
        gasUsed: null,
        effectiveGasPrice: null,
        timestamp: null,
        datetime: null,
        logs: null,
      });
      vi.mocked(getTransaction).mockResolvedValue(txInfo);

      const client = createMockReadClient();

      try {
        await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
        expect.fail('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(GIWAError);
        expect((err as GIWAError).code).toBe(GIWAErrorCode.DIAG_TX_PENDING);
      }
    });
  });

  // ── 6b. Preconfirmed TX (Flashblocks) ─────────────────────────────────
  //
  // The receipt exists but the block is not sealed. Replaying eth_call at that
  // block fails with "block not found", which used to come out as "Transaction
  // reverted with no reason". Diagnosis must wait for the block instead.
  describe('preconfirmed TX', () => {
    const preconfirmed = () => makeTxInfo({
      status: 'reverted',
      inclusion: 'preconfirmed',
      blockNumber: 5n,
      blockHash: null,
    });
    const sealed = () => makeTxInfo({
      status: 'reverted',
      inclusion: 'sealed',
      blockNumber: 5n,
      blockHash: MOCK_BLOCK_HASH,
    });

    it('waits for the block to seal, then diagnoses the sealed transaction', async () => {
      vi.mocked(getTransaction).mockClear();
      vi.mocked(getTransaction)
        .mockResolvedValueOnce(preconfirmed())
        .mockResolvedValueOnce(sealed());

      const heads = ['0x4', '0x5'];
      const client = createMockReadClient({
        eth_blockNumber: () => heads.shift() ?? '0x5',
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', blockNumber: '0x5' }),
        eth_call: () => {
          throw {
            details: 'execution reverted',
            walk() { return this; },
            data: { data: ERROR_STRING_DATA },
          };
        },
        debug_traceTransaction: () => { throw new Error('not supported'); },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(getTransaction).toHaveBeenCalledTimes(2);
      expect(result.inclusion).toBe('sealed');
      expect(result.blockHash).toBe(MOCK_BLOCK_HASH);
      expect(result.diagnosis.reason).toBe('Insufficient balance');
    });

    it('reads only the chain while waiting for the seal, and resolves the ABI once afterwards', async () => {
      // A slow explorer must not eat into the seal wait: it used to be queried on
      // every round, so a sealed transaction could time out as "not sealed yet".
      const transferAbi: Abi = [{ type: 'function', name: 'ping', inputs: [], outputs: [], stateMutability: 'nonpayable' }];
      vi.mocked(getTransaction).mockClear();
      vi.mocked(resolveABI).mockClear();
      vi.mocked(getTransaction)
        .mockResolvedValueOnce({ ...preconfirmed(), data: '0x5c36b186' })
        .mockResolvedValueOnce({ ...sealed(), data: '0x5c36b186' });
      vi.mocked(resolveABI).mockImplementation(async (_, options) => (options?.calldataSelector === '0x5c36b186' ? transferAbi : null));
      const heads = ['0x4', '0x5'];
      const client = createMockReadClient({
        eth_blockNumber: () => heads.shift() ?? '0x5',
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', blockNumber: '0x5' }),
        eth_call: () => { throw { details: 'execution reverted', walk() { return this; }, data: { data: ERROR_STRING_DATA } }; },
        debug_traceTransaction: () => { throw new Error('not supported'); },
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.inclusion).toBe('sealed');
      for (const [, params] of vi.mocked(getTransaction).mock.calls) expect(params).not.toHaveProperty('autoResolve', true);
      expect(vi.mocked(resolveABI).mock.calls.filter(([, o]) => o?.calldataSelector === '0x5c36b186')).toHaveLength(1);
      expect(result.decodedCall).toMatchObject({ functionName: 'ping' });
    });

    it('does not fail the diagnosis on one failed block-number lookup while waiting for the seal', async () => {
      vi.mocked(getTransaction).mockClear();
      vi.mocked(getTransaction)
        .mockResolvedValueOnce(preconfirmed())
        .mockResolvedValueOnce(sealed());
      let lookups = 0;
      const client = createMockReadClient({
        eth_blockNumber: () => {
          if (++lookups === 1) throw rateLimited();
          return '0x5';
        },
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', blockNumber: '0x5' }),
        eth_call: () => { throw { details: 'execution reverted', walk() { return this; }, data: { data: ERROR_STRING_DATA } }; },
        debug_traceTransaction: () => { throw new Error('not supported'); },
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.inclusion).toBe('sealed');
      expect(result.diagnosis.reason).toBe('Insufficient balance');
    });

    it('keeps waiting when the transaction is preconfirmed again at a later height', async () => {
      // Block 5 seals, but the re-fetch finds the transaction preconfirmed at 6.
      // Diagnosing then would replay against an unsealed block.
      vi.mocked(getTransaction).mockClear();
      vi.mocked(getTransaction)
        .mockResolvedValueOnce(preconfirmed())
        .mockResolvedValueOnce(makeTxInfo({ status: 'reverted', inclusion: 'preconfirmed', blockNumber: 6n, blockHash: null }))
        .mockResolvedValueOnce(makeTxInfo({ status: 'reverted', inclusion: 'sealed', blockNumber: 6n, blockHash: MOCK_BLOCK_HASH }));

      const heads = ['0x5', '0x5', '0x6'];
      const client = createMockReadClient({
        eth_blockNumber: () => heads.shift() ?? '0x6',
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', blockNumber: '0x6' }),
        eth_call: () => {
          throw { details: 'execution reverted', walk() { return this; }, data: { data: ERROR_STRING_DATA } };
        },
        debug_traceTransaction: () => { throw new Error('not supported'); },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(getTransaction).toHaveBeenCalledTimes(3);
      expect(result.inclusion).toBe('sealed');
      expect(result.blockNumber).toBe(6n);
    });

    it('throws DIAG_TX_PENDING when the block does not seal in time', async () => {
      vi.useFakeTimers();
      try {
        vi.mocked(getTransaction).mockResolvedValue(preconfirmed());
        const client = createMockReadClient({ eth_blockNumber: () => '0x4' });

        const run = diagnoseTransaction(client, { hash: MOCK_TX_HASH });
        const assertion = expect(run).rejects.toMatchObject({
          code: GIWAErrorCode.DIAG_TX_PENDING,
          message: expect.stringMatching(/preconfirmed but its block is not sealed/),
        });
        await vi.advanceTimersByTimeAsync(6_000);
        await assertion;
      } finally {
        vi.useRealTimers();
      }
    });

    it('paces re-fetches while the RPC keeps returning a preconfirmation at a sealed height', async () => {
      // Head is at 5 (sealed), yet every re-fetch still says preconfirmed at 5.
      // Without a pause the loop would re-fetch back to back for five seconds.
      vi.useFakeTimers();
      try {
        vi.mocked(getTransaction).mockReset();
        // Capped so that a loop without a pause fails here instead of spinning.
        let calls = 0;
        vi.mocked(getTransaction).mockImplementation(async () => {
          if (++calls > 100) throw new Error('re-fetched back to back');
          return preconfirmed();
        });
        const client = createMockReadClient({ eth_blockNumber: () => '0x5' });

        let outcome: unknown = 'still waiting';
        diagnoseTransaction(client, { hash: MOCK_TX_HASH }).then(
          () => { outcome = 'resolved'; },
          (error) => { outcome = error; },
        );
        await vi.advanceTimersByTimeAsync(5_500);

        expect(outcome).toMatchObject({ code: GIWAErrorCode.DIAG_TX_PENDING });
        // ~5000 / 250 rounds, not thousands.
        expect(vi.mocked(getTransaction).mock.calls.length).toBeLessThanOrEqual(25);
      } finally {
        vi.useRealTimers();
      }
    });

    it('paces re-fetches when a load-balanced RPC alternates between two sealed heights', async () => {
      // Head is at 6 (both sealed); re-fetches answer preconfirmed at 5, 6, 5, 6, …
      // The height changes every round, so pausing only on a repeat would never pause.
      vi.useFakeTimers();
      try {
        vi.mocked(getTransaction).mockReset();
        let calls = 0;
        vi.mocked(getTransaction).mockImplementation(async () => {
          if (++calls > 100) throw new Error('re-fetched back to back');
          return makeTxInfo({ status: 'reverted', inclusion: 'preconfirmed', blockNumber: calls % 2 ? 5n : 6n, blockHash: null });
        });
        const client = createMockReadClient({ eth_blockNumber: () => '0x6' });

        let outcome: unknown = 'still waiting';
        diagnoseTransaction(client, { hash: MOCK_TX_HASH }).then(
          () => { outcome = 'resolved'; },
          (error) => { outcome = error; },
        );
        await vi.advanceTimersByTimeAsync(5_500);

        expect(outcome).toMatchObject({ code: GIWAErrorCode.DIAG_TX_PENDING });
        expect(vi.mocked(getTransaction).mock.calls.length).toBeLessThanOrEqual(25);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not pause after a round that already took longer than the pause', async () => {
      // Block 6 seals; its re-fetch takes 4.8s and answers preconfirmed at 5 (a
      // lagging node). 5 is sealed and the next re-fetch answers in 50ms: a full
      // pause here would spend the last 200ms waiting and give up instead.
      vi.useFakeTimers();
      try {
        vi.mocked(getTransaction).mockReset();
        vi.mocked(getTransaction)
          .mockResolvedValueOnce(makeTxInfo({ status: 'reverted', inclusion: 'preconfirmed', blockNumber: 6n, blockHash: null }))
          .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(preconfirmed()), 4_800)))
          .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(sealed()), 50)));
        const client = createMockReadClient({
          eth_blockNumber: () => '0x6',
          eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', blockNumber: '0x5' }),
          eth_call: () => { throw { details: 'execution reverted', walk() { return this; }, data: { data: ERROR_STRING_DATA } }; },
          debug_traceTransaction: () => { throw new Error('not supported'); },
        });

        let outcome: unknown = 'still waiting';
        diagnoseTransaction(client, { hash: MOCK_TX_HASH }).then(
          (result) => { outcome = result; },
          (error) => { outcome = error; },
        );
        await vi.advanceTimersByTimeAsync(5_500);
        // Not given up at the 5-second mark; the rest of the diagnosis (RPC retries
        // on the refused trace) may still be running.
        expect(outcome).not.toMatchObject({ code: GIWAErrorCode.DIAG_TX_PENDING });
        await vi.advanceTimersByTimeAsync(30_000);
        expect(outcome).toMatchObject({ inclusion: 'sealed', diagnosis: { reason: 'Insufficient balance' } });
      } finally {
        vi.useRealTimers();
      }
    });

    it('counts a slow re-fetch against the same 5 seconds', async () => {
      // Sealed at 0x5 right away, but the re-fetch takes 9s. Waiting for it would
      // stretch the 5-second limit to 9 seconds.
      vi.useFakeTimers();
      try {
        vi.mocked(getTransaction).mockReset();
        vi.mocked(getTransaction)
          .mockResolvedValueOnce(preconfirmed())
          .mockImplementationOnce(() => new Promise((resolve) =>
            setTimeout(() => resolve(makeTxInfo({ status: 'reverted', inclusion: 'sealed' })), 9_000)));
        const client = createMockReadClient({ eth_blockNumber: () => '0x5' });

        // Check what has settled by 5.5s instead of awaiting the promise, so a
        // regression fails here rather than hanging on the 9-second re-fetch.
        let outcome: unknown = 'still waiting';
        diagnoseTransaction(client, { hash: MOCK_TX_HASH }).then(
          () => { outcome = 'resolved'; },
          (error) => { outcome = error; },
        );
        await vi.advanceTimersByTimeAsync(5_500);
        expect(outcome).toMatchObject({ code: GIWAErrorCode.DIAG_TX_PENDING });
        await vi.advanceTimersByTimeAsync(5_000); // let the slow re-fetch finish
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // ── 6c. Trace as revert source, operator fee ──────────────────────────
  describe('trace revert data and operator fee', () => {
    const GPO = '0x420000000000000000000000000000000000000f';
    const reverted = () => makeTxInfo({ status: 'reverted' });

    function traceWithOutput(output: Hex) {
      return {
        type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed: '0x5208',
        input: '0x', output, error: 'execution reverted',
      };
    }

    it('decodes revert data from the trace without an eth_call replay', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(reverted());
      const replayed: string[] = [];
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        debug_traceTransaction: () => traceWithOutput(ERROR_STRING_DATA),
        eth_call: (call) => {
          const to = String((call as { to?: string }).to ?? '').toLowerCase();
          if (to !== GPO) replayed.push(to);
          return '0x' + '00'.repeat(32);
        },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.reason).toBe('Insufficient balance');
      expect(replayed).toEqual([]);
      expect(result.diagnosis.traceUnavailableReason).toBeNull();
    });

    it("does not replay when the trace shows the call returned nothing ('0x')", async () => {
      // The replay runs against the state after the block; it could hit an error
      // the transaction never did. The trace's empty output is the real answer.
      vi.mocked(getTransaction).mockResolvedValueOnce(reverted());
      const replayed: string[] = [];
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        debug_traceTransaction: () => traceWithOutput('0x'),
        eth_call: (call) => {
          const to = String((call as { to?: string }).to ?? '').toLowerCase();
          if (to === GPO) return '0x' + '00'.repeat(32);
          replayed.push(to);
          throw { details: 'execution reverted', walk() { return this; }, data: { data: PANIC_DATA } };
        },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(replayed).toEqual([]);
      expect(result.diagnosis.reason).toBe('Transaction reverted with no reason');
      expect(result.diagnosis.decodedError).toBeNull();
    });

    it('falls back to the eth_call replay when the trace is rate limited, and says why', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(reverted());
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        debug_traceTransaction: () => {
          throw Object.assign(new Error('over rate limit'), { code: -32016 });
        },
        eth_call: (call) => {
          const to = String((call as { to?: string }).to ?? '').toLowerCase();
          if (to === GPO) return '0x' + '00'.repeat(32);
          throw {
            details: 'execution reverted',
            walk() { return this; },
            data: { data: PANIC_DATA },
          };
        },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.trace).toBeNull();
      expect(result.diagnosis.traceUnavailableReason).toBe('rate-limited');
      expect(result.diagnosis.decodedError?.errorName).toBe('Panic');
    });

    it('includes the operator fee from the GasPriceOracle in the total cost', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_call: () => '0x' + (777).toString(16).padStart(64, '0'),
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.gasAnalysis.operatorFee).toBe(777n);
      expect(result.diagnosis.traceUnavailableReason).toBeNull();
    });

    it('is DIAG_TX_PENDING, not a success with an unknown fee, when the block is replaced before the fee lookup', async () => {
      // Block A passed the receipt check; then A is replaced, so the oracle call
      // pinned to A fails and another block is at its height.
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_call: () => { throw Object.assign(new Error('block not found: canonical hash ' + MOCK_BLOCK_HASH), { code: -32001 }); },
        eth_getBlockByNumber: () => mockBlockResponse('0x' + 'cc'.repeat(32)),
      });
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.DIAG_TX_PENDING,
        message: expect.stringContaining('block changed'),
      });
    });

    it("is DIAG_TX_PENDING when the node says the fee lookup's block is not canonical", async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_call: () => { throw Object.assign(new Error('hash is not currently canonical'), { code: -32000 }); },
      });
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.DIAG_TX_PENDING,
      });
    });

    // The head rolled back past the block and nothing replaces it yet: the
    // oracle call does not find the block, and neither does the height lookup.
    const rolledBack = (receipt: () => unknown) => createMockReadClient({
      eth_getTransactionReceipt: receipt,
      eth_call: () => { throw Object.assign(new Error('block not found: canonical hash ' + MOCK_BLOCK_HASH), { code: -32001 }); },
      eth_getBlockByNumber: () => null,
    });

    it('is DIAG_TX_PENDING, not a success, when the block is gone with nothing at its height and so is the receipt', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      let reads = 0;
      const client = rolledBack(() => (++reads === 1 ? makeReceiptResponse() : null));
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.DIAG_TX_PENDING,
      });
      expect(reads).toBe(2);
    });

    it('fails rather than report a success when the block is not found and every follow-up lookup fails', async () => {
      // -32001 on the oracle call, then the height lookup and the receipt re-read
      // are rate limited: nothing confirms the transaction is still in its block.
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      let reads = 0;
      const limited = () => { throw Object.assign(new Error('over rate limit'), { code: -32016 }); };
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => (++reads === 1 ? makeReceiptResponse() : limited()),
        eth_call: () => { throw Object.assign(new Error('block not found: canonical hash ' + MOCK_BLOCK_HASH), { code: -32001 }); },
        eth_getBlockByNumber: limited,
      });
      const outcome = await diagnoseTransaction(client, { hash: MOCK_TX_HASH }).then(() => 'resolved', (e: GIWAError) => e.code);
      expect(outcome).toBe(GIWAErrorCode.TX_QUERY_FAILED);
      expect(reads).toBeGreaterThan(1);
    });

    it('is DIAG_TX_PENDING when the re-read receipt is in the same block with another outcome', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      let reads = 0;
      // Same block hash, but now reverted.
      const client = rolledBack(() => makeReceiptResponse(++reads === 1 ? {} : { status: '0x0' }));
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({ code: GIWAErrorCode.DIAG_TX_PENDING });
    });

    it('reports the fee as unknown when the block is not found but the receipt still points at it', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      const client = rolledBack(() => makeReceiptResponse());
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.failureType).toBeNull();
      expect(result.diagnosis.gasAnalysis.operatorFee).toBeNull();
    });

    it('keeps the diagnosis, with the fee unknown, when the fee lookup is rate limited', async () => {
      // Nothing more is read for it: a rate-limited RPC would fail a re-check too,
      // and lose what was already confirmed.
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      let reads = 0;
      const limited = () => { throw Object.assign(new Error('rate limit exceeded'), { code: -32005 }); };
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => (++reads === 1 ? makeReceiptResponse() : limited()),
        eth_call: limited,
        eth_getBlockByNumber: limited,
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.failureType).toBeNull();
      expect(result.diagnosis.gasAnalysis.operatorFee).toBeNull();
    });
  });

  // ── 6d. Deposit transaction ──────────────────────────────────────────
  describe('deposit transaction', () => {
    it('is not charged an operator fee, even when the oracle would return one', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      const oracle = vi.fn(() => '0x' + (777).toString(16).padStart(64, '0'));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ type: '0x7e' }),
        eth_call: oracle,
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      const gas = result.diagnosis.gasAnalysis;
      expect(gas.operatorFee).toBe(0n);
      expect(gas.totalCostWei).toBe(21000n * 1000000000n);
      expect(oracle).not.toHaveBeenCalled();
    });

    it('pays no L1 data fee: a missing l1Fee is 0, not unknown', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ type: '0x7e' }),
        eth_call: () => '0x' + '00'.repeat(32),
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.gasAnalysis.l1Fee).toBe(0n);
    });

    it('keeps a missing l1Fee unknown (null) for a regular transaction', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success' }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_call: () => '0x' + '00'.repeat(32),
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.gasAnalysis.l1Fee).toBeNull();
    });


    it('does not apply the per-transaction gas cap advice', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({
        status: 'reverted',
        gasLimit: 20_000_000n,
        gasUsed: 20_000_000n,
      }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({
          status: '0x0', type: '0x7e', gasUsed: '0x' + (20_000_000).toString(16),
        }),
        eth_call: () => '0x' + '00'.repeat(32),
        debug_traceTransaction: () => { throw new Error('not supported'); },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.failureType).toBe('out-of-gas');
      expect(result.diagnosis.suggestion).toContain('Increase the gas limit.');
      expect(result.diagnosis.suggestion).not.toContain('16777216');
    });
  });

  // ── 6e. Block changed during diagnosis ─────────────────────────────
  describe('block changed during diagnosis', () => {
    const OTHER_BLOCK = ('0x' + 'b0'.repeat(32)) as Hash;

    it('stops when the receipt no longer points at the block the transaction was read from', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted' }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', blockHash: OTHER_BLOCK }),
        eth_call: () => '0x' + '00'.repeat(32),
      });
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.DIAG_TX_PENDING,
        message: expect.stringContaining('block changed'),
      });
    });

    it('does not add up block A\'s execution fee and block B\'s L1 fee', async () => {
      // Read in block A; the receipt read for the L1 fee is already in block B,
      // with another gasUsed and l1Fee.
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'success', gasUsed: 21000n }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ blockHash: OTHER_BLOCK, gasUsed: '0x7530', l1Fee: '0x2386F26FC10000' }),
        eth_call: () => '0x' + '00'.repeat(32),
      });
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.DIAG_TX_PENDING,
      });
    });

    it('is DIAG_TX_PENDING when the replay does not find the block, nor any at its height, and the receipt is gone', async () => {
      // The trace was refused, so the replay is the only source of the reason.
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted' }));
      let reads = 0;
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => (++reads === 1 ? makeReceiptResponse({ status: '0x0' }) : null),
        debug_traceTransaction: () => { throw Object.assign(new Error('over rate limit'), { code: -32016 }); },
        eth_call: (call) => {
          const to = String((call as { to?: string }).to ?? '').toLowerCase();
          if (to === '0x420000000000000000000000000000000000000f') return '0x' + '00'.repeat(32);
          throw Object.assign(new Error('block not found: canonical hash ' + MOCK_BLOCK_HASH), { code: -32001 });
        },
        eth_getBlockByNumber: () => null,
      });
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.DIAG_TX_PENDING,
      });
    });

    // The trace is refused and the replay gives nothing about the block, but the
    // block is replaced before the diagnosis is reported.
    const replacedAfterTheChecks = (to: string | null, replay: () => unknown) => {
      let reads = 0;
      return createMockReadClient({
        eth_getTransactionReceipt: () => (++reads === 1
          ? makeReceiptResponse({ status: '0x0', contractAddress: to === null ? MOCK_TO : null, to })
          : makeReceiptResponse({ status: '0x0', blockHash: OTHER_BLOCK })),
        debug_traceTransaction: () => { throw Object.assign(new Error('over rate limit'), { code: -32016 }); },
        eth_call: (call) => {
          const target = String((call as { to?: string }).to ?? '').toLowerCase();
          if (target === '0x420000000000000000000000000000000000000f') return '0x' + '00'.repeat(32);
          return replay();
        },
      });
    };

    it('is DIAG_TX_PENDING when the block changes after the checks and the trace was refused (replay rate limited)', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted' }));
      const client = replacedAfterTheChecks(MOCK_TO, () => { throw Object.assign(new Error('rate limit exceeded'), { code: -32005 }); });
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({ code: GIWAErrorCode.DIAG_TX_PENDING });
    });

    it('is DIAG_TX_PENDING for a failed creation whose block changes after the checks (no trace, no replay)', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted', to: null }));
      const client = replacedAfterTheChecks(null, () => '0x');
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({ code: GIWAErrorCode.DIAG_TX_PENDING });
    });

    it('keeps the diagnosis when that last receipt re-read itself fails (rate limited)', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted' }));
      let reads = 0;
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => {
          if (++reads === 1) return makeReceiptResponse({ status: '0x0' });
          throw Object.assign(new Error('rate limit exceeded'), { code: -32005 });
        },
        debug_traceTransaction: () => { throw Object.assign(new Error('over rate limit'), { code: -32016 }); },
        eth_call: (call) => {
          const target = String((call as { to?: string }).to ?? '').toLowerCase();
          if (target === '0x420000000000000000000000000000000000000f') return '0x' + '00'.repeat(32);
          throw { details: 'execution reverted', walk() { return this; }, data: { data: ERROR_STRING_DATA } };
        },
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reason).toBe('Insufficient balance');
    });

    it('pins the eth_call replay to the original block hash', async () => {
      // The trace was refused (rate limit), so the replay is the only source; at
      // the same height after a reorg it would read another block's state.
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted' }));
      const blocks: unknown[] = [];
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        debug_traceTransaction: () => { throw Object.assign(new Error('over rate limit'), { code: -32016 }); },
        eth_call: (call, block) => {
          const to = String((call as { to?: string }).to ?? '').toLowerCase();
          if (to === '0x420000000000000000000000000000000000000f') return '0x' + '00'.repeat(32);
          blocks.push(block);
          throw { details: 'execution reverted', walk() { return this; }, data: { data: ERROR_STRING_DATA } };
        },
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reason).toBe('Insufficient balance');
      // viem may retry the call; every attempt is pinned to the block.
      expect(blocks.length).toBeGreaterThan(0);
      for (const block of blocks) expect(block).toEqual({ blockHash: MOCK_BLOCK_HASH, requireCanonical: true });
    });

    it('is DIAG_TX_PENDING when the replay block is no longer canonical', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted' }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        debug_traceTransaction: () => { throw Object.assign(new Error('over rate limit'), { code: -32016 }); },
        eth_call: (call) => {
          const to = String((call as { to?: string }).to ?? '').toLowerCase();
          if (to === '0x420000000000000000000000000000000000000f') return '0x' + '00'.repeat(32);
          throw Object.assign(new Error('block not found: canonical hash ' + MOCK_BLOCK_HASH), { code: -32001 });
        },
        // Another block is at the height now.
        eth_getBlockByNumber: () => mockBlockResponse('0x' + 'cc'.repeat(32)),
      });
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.DIAG_TX_PENDING,
        message: expect.stringContaining('block changed'),
      });
    });

    it('keeps the diagnosis, without the unconfirmed trace, when only the re-read after the trace is rate limited', async () => {
      // The trace cannot be pinned to the block; with the check after it refused,
      // it is left out and the reason comes from the replay, which is pinned.
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted' }));
      let reads = 0;
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => {
          if (++reads === 2) throw rateLimited();
          return makeReceiptResponse({ status: '0x0' });
        },
        eth_call: (call) => {
          if ((call as { to?: string }).to?.toLowerCase() !== MOCK_TO.toLowerCase()) return '0x' + '00'.repeat(32);
          throw { details: 'execution reverted', walk() { return this; }, data: { data: ERROR_STRING_DATA } };
        },
        debug_traceTransaction: () => ({
          type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed: '0x5208', input: '0x', output: CUSTOM_ERROR_DATA, error: 'execution reverted',
        }),
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.trace).toBeNull();
      // Not "the trace failed": the trace came, the receipt re-read after it did not.
      expect(result.diagnosis.traceUnavailableReason).toBe('unverified');
      expect(result.diagnosis.reason).toBe('Insufficient balance');
      expect(result.diagnosis.suggestion).toContain('checking that the transaction is still in its block');
      expect(result.gasUsed).toBe(21000n);
    });

    it('is DIAG_TX_PENDING when the receipt is gone after the trace', async () => {
      // Reorged out and not yet in a new block: the re-read finds no receipt.
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted' }));
      let reads = 0;
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => (++reads === 1 ? makeReceiptResponse({ status: '0x0' }) : null),
        eth_call: () => '0x' + '00'.repeat(32),
        debug_traceTransaction: () => ({
          type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed: '0x5208', input: '0x', output: ERROR_STRING_DATA, error: 'execution reverted',
        }),
      });
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.DIAG_TX_PENDING,
      });
    });

    it("does not show a trace's revert reason from another execution after a reorg", async () => {
      // The block is replaced between the receipt and the trace: the trace (read
      // by hash) may describe the transaction in the new block.
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted' }));
      let reads = 0;
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', blockHash: ++reads === 1 ? MOCK_BLOCK_HASH : OTHER_BLOCK }),
        eth_call: () => '0x' + '00'.repeat(32),
        debug_traceTransaction: () => ({
          type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed: '0x5208', input: '0x', output: ERROR_STRING_DATA, error: 'execution reverted',
        }),
      });
      await expect(diagnoseTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.DIAG_TX_PENDING,
      });
    });
  });

  // ── 7. TX not found ───────────────────────────────────────────────────
  describe('TX not found', () => {
    it('propagates TX_NOT_FOUND from getTransaction', async () => {
      vi.mocked(getTransaction).mockRejectedValue(
        new GIWAError({
          code: GIWAErrorCode.TX_NOT_FOUND,
          message: `Transaction not found: ${MOCK_TX_HASH}`,
        }),
      );

      const client = createMockReadClient();

      try {
        await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
        expect.fail('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(GIWAError);
        expect((err as GIWAError).code).toBe(GIWAErrorCode.TX_NOT_FOUND);
      }
    });
  });

  // ── 8. Trace available ────────────────────────────────────────────────
  describe('trace available', () => {
    it('includes trace array when debug RPC available (reverted TX)', async () => {
      const txInfo = makeTxInfo({ status: 'reverted', data: '0xabcdef12' });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      const traceResponse = {
        type: 'CALL',
        from: MOCK_FROM.toLowerCase(),
        to: MOCK_TO.toLowerCase(),
        gas: '0x186a0',
        gasUsed: '0x5208',
        input: '0xabcdef12',
        output: '0x',
        error: 'execution reverted',
        revertReason: 'Insufficient balance',
      };

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        eth_call: () => {
          throw {
            details: 'execution reverted',
            walk() { return this; },
            data: { data: ERROR_STRING_DATA },
          };
        },
        debug_traceTransaction: () => traceResponse,
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.trace).not.toBeNull();
      expect(result.diagnosis.trace!.length).toBeGreaterThanOrEqual(1);
      expect(result.diagnosis.trace![0].type).toBe('CALL');
      expect(result.diagnosis.trace![0].depth).toBe(0);
    });
  });

  // ── 9. Trace unavailable ──────────────────────────────────────────────
  describe('trace unavailable', () => {
    it('returns trace null when debug RPC unavailable', async () => {
      const txInfo = makeTxInfo({ status: 'reverted', data: '0xabcdef12' });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        eth_call: () => {
          throw {
            details: 'execution reverted',
            walk() { return this; },
            data: { data: ERROR_STRING_DATA },
          };
        },
        // No debug_traceTransaction handler → mock transport throws "Unhandled RPC method"
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.trace).toBeNull();
    });

    // Only a revert confirmed to return nothing is "no reason"; a replay that
    // told nothing leaves the reason unknown — and an ABI would not help.
    const replayAnswering = (call: () => unknown, trace: () => unknown = () => { throw Object.assign(new Error('the method debug_traceTransaction does not exist'), { code: -32601 }); }) => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted', data: '0xabcdef12' }));
      return createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        eth_call: (request) => ((request as { to?: string }).to?.toLowerCase() === MOCK_TO.toLowerCase() ? call() : '0x' + '00'.repeat(32)),
        debug_traceTransaction: trace,
      });
    };

    it.each([
      ['refuses the block-hash parameter (-32602)', () => { throw Object.assign(new Error('invalid argument 1: hex string without 0x prefix'), { code: -32602 }); }],
      ['is rate limited', () => { throw rateLimited(); }],
    ])('says the reason is unknown, not "no reason", when the replay %s', async (_, call) => {
      const result = await diagnoseTransaction(replayAnswering(call), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reason).toMatch(/^Revert reason unknown: it could not be read/);
      expect(result.diagnosis.suggestion).toContain('could not be read');
      expect(result.diagnosis.suggestion).not.toContain('--abi');
    });

    it('says the reason is unknown when the trace is rate limited too', async () => {
      const result = await diagnoseTransaction(replayAnswering(() => { throw rateLimited(); }, () => { throw rateLimited(); }), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.traceUnavailableReason).toBe('rate-limited');
      expect(result.diagnosis.reason).toMatch(/^Revert reason unknown/);
    });

    it('says the reason is unknown when the replay does not revert (the state after the block differs)', async () => {
      const result = await diagnoseTransaction(replayAnswering(() => '0x'), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reason).toBe('Revert reason unknown: replayed on the state after its block, the call does not revert.');
      expect(result.diagnosis.suggestion).not.toContain('--abi');
    });

    it.each([
      ['no data at all (a node can leave it out)', () => { throw { details: 'execution reverted: Insufficient balance', walk() { return this; } }; }],
      ["an empty '0x'", () => { throw { details: 'execution reverted', walk() { return this; }, data: { data: '0x' } }; }],
    ])('keeps the reason unknown when the replay reverts with %s — no evidence the transaction itself returned none', async (_, call) => {
      const result = await diagnoseTransaction(replayAnswering(call), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reason).toBe('Revert reason unknown: replayed on the state after its block, the call reverted without revert data.');
      expect(result.diagnosis.reasonSource).toBeNull();
      expect(result.diagnosis.suggestion).not.toContain('--abi');
    });

    it('says "no reason" only when the trace shows the transaction returned nothing — and does not ask for an ABI', async () => {
      const result = await diagnoseTransaction(replayAnswering(
        () => { throw new Error('the replay must not run'); },
        () => ({ type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed: '0x5208', input: '0xabcdef12', output: '0x', error: 'execution reverted' }),
      ), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reason).toBe('Transaction reverted with no reason');
      expect(result.diagnosis.reasonSource).toBe('trace');
      expect(result.diagnosis.suggestion).toContain('gave no reason');
      expect(result.diagnosis.suggestion).not.toContain('--abi');
    });

    it("marks a reason decoded from the replay as the replay's — the transaction itself may have failed differently", async () => {
      const result = await diagnoseTransaction(replayAnswering(() => { throw { details: 'execution reverted', walk() { return this; }, data: { data: ERROR_STRING_DATA } }; }), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reason).toBe('Insufficient balance');
      expect(result.diagnosis.reasonSource).toBe('replay');
      // The suggestion says so too: a caller that reads only it is not told the replay's error is the cause.
      expect(result.diagnosis.suggestion).toMatch(/^Seen in a replay on the state after its block/);
    });

    it('says a failed creation cannot be replayed, not that its replay failed', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted', to: null, data: '0x6080' }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        eth_call: () => '0x' + '00'.repeat(32),
        debug_traceTransaction: () => ({ type: 'CREATE', from: MOCK_FROM, gasUsed: '0x5208', input: '0x6080', error: 'execution reverted' }),
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reason).toBe('Contract creation failed');
      expect(result.diagnosis.suggestion).toContain('A contract creation cannot be replayed');
      expect(result.diagnosis.suggestion).not.toContain('replay failed');
    });

    it("sources a failed creation's empty trace output to the trace", async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted', to: null, data: '0x6080' }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        eth_call: () => '0x' + '00'.repeat(32),
        debug_traceTransaction: () => ({ type: 'CREATE', from: MOCK_FROM, gasUsed: '0x5208', input: '0x6080', output: '0x', error: 'execution reverted' }),
      });
      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reason).toBe('Contract creation failed');
      expect(result.diagnosis.reasonSource).toBe('trace');
    });

    it('does not ask for an ABI for revert data shorter than an error selector', async () => {
      const result = await diagnoseTransaction(replayAnswering(() => { throw { details: 'execution reverted', walk() { return this; }, data: { data: '0x01' } }; }), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reason).toBe('0x01');
      expect(result.diagnosis.suggestion).toContain('shorter than an error selector');
      expect(result.diagnosis.suggestion).not.toContain('--abi');
    });

    it("says an undecoded error from the replay is the replay's", async () => {
      const result = await diagnoseTransaction(replayAnswering(() => { throw { details: 'execution reverted', walk() { return this; }, data: { data: '0x12345678' } }; }), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.reasonSource).toBe('replay');
      expect(result.diagnosis.suggestion).toMatch(/--abi.*Seen in a replay on the state after its block/);
    });

    it('does not cite the per-transaction gas cap on a chain where it is not known to apply', async () => {
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted', gasLimit: 16_777_216n, gasUsed: 16_777_216n, data: '0xabcdef12' }));
      const base = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', gasUsed: '0x1000000' }),
        eth_call: () => '0x' + '00'.repeat(32),
        debug_traceTransaction: () => ({ type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed: '0x1000000', input: '0xabcdef12', error: 'out of gas' }),
      });
      const result = await diagnoseTransaction({ ...base, chain: { ...base.chain, id: 1 } } as never, { hash: MOCK_TX_HASH });
      expect(result.diagnosis.failureType).toBe('out-of-gas');
      expect(result.diagnosis.suggestion).toBe('Transaction ran out of gas (used 100.00% of 16777216 gas limit). Increase the gas limit.');
    });

    it('does not call a trace that came back unavailable when it has no revert data and the replay fails', async () => {
      const result = await diagnoseTransaction(replayAnswering(
        () => { throw rateLimited(); },
        // Fetched, but the failed top-level call has no usable output.
        () => ({ type: 'CALL', from: MOCK_FROM, to: MOCK_TO, gasUsed: '0x5208', input: '0xabcdef12', error: 'execution reverted' }),
      ), { hash: MOCK_TX_HASH });
      expect(result.diagnosis.trace).not.toBeNull();
      expect(result.diagnosis.traceUnavailableReason).toBeNull();
      expect(result.diagnosis.reason).toBe('Revert reason unknown: the trace has no revert data and the replay failed.');
      expect(result.diagnosis.suggestion).toContain("The trace came back without the top-level call's output");
      expect(result.diagnosis.suggestion).not.toContain('serves debug_traceTransaction');
    });
  });

  // ── 10. L1 fee present ────────────────────────────────────────────────
  describe('L1 fee in gas analysis', () => {
    it('includes l1Fee and totalCostWei from OP Stack receipt', async () => {
      const txInfo = makeTxInfo({
        status: 'success',
        gasUsed: 21000n,
        effectiveGasPrice: 1000000000n, // 1 gwei
      });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({
          l1Fee: '0x2386F26FC10000', // 10000000000000000 = 0.01 ETH
        }),
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.gasAnalysis).toBeDefined();
      expect(result.diagnosis.gasAnalysis.l1Fee).toBe(10000000000000000n);
      // Total = L2 (21000 * 1gwei = 21000000000000) + L1 (10000000000000000)
      expect(result.diagnosis.gasAnalysis.totalCostWei).toBe(
        21000n * 1000000000n + 10000000000000000n,
      );
    });
  });

  // ── 11. Contract creation TX (to: null) ───────────────────────────────
  describe('contract creation TX', () => {
    it('sets reason "Contract creation failed", skips eth_call replay', async () => {
      const txInfo = makeTxInfo({
        status: 'reverted',
        to: null,
        data: '0x6080604052',
      });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      // The revert replay must NOT run (no `to` address). Other eth_calls are
      // fine — the operator fee is read from the GasPriceOracle predeploy.
      let ethCallCalled = false;
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', to: null }),
        eth_call: (call) => {
          const to = String((call as { to?: string }).to ?? '').toLowerCase();
          if (to !== '0x420000000000000000000000000000000000000f') ethCallCalled = true;
          return '0x' + '00'.repeat(32);
        },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.failureType).toBe('revert');
      expect(result.diagnosis.reason).toBe('Contract creation failed');
      expect(result.diagnosis.decodedError).toBeNull();
      // extractRevertData returns null when to is null, so eth_call is not called
      expect(ethCallCalled).toBe(false);
    });

    it("decodes a constructor's Error(string) from the trace", async () => {
      vi.mocked(resolveABI).mockClear();
      vi.mocked(getTransaction).mockResolvedValueOnce(makeTxInfo({ status: 'reverted', to: null, data: '0x6080604052' }));
      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0', to: null }),
        eth_call: () => '0x' + '00'.repeat(32),
        debug_traceTransaction: () => ({
          type: 'CREATE', from: MOCK_FROM, gasUsed: '0x5208', input: '0x6080604052',
          output: ERROR_STRING_DATA, error: 'execution reverted',
        }),
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.reason).toBe('Insufficient balance');
      expect(result.diagnosis.decodedError?.errorName).toBe('Error');
      // No deployed code to resolve an ABI from
      expect(resolveABI).not.toHaveBeenCalled();
    });
  });

  // ── 12. No-arg custom error (selector only, 4 bytes) ─────────────────
  describe('no-arg custom error via ABI resolve', () => {
    it('decodes 4-byte selector when resolveABI returns matching ABI', async () => {
      const noArgErrorAbi: Abi = [
        { type: 'error' as const, name: 'TransferProhibited', inputs: [] },
      ];
      const noArgRevertData = '0x6225bc95' as Hex; // exactly 4 bytes

      const txInfo = makeTxInfo({ status: 'reverted', data: '0xabcdef12' });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);
      // Resolved for the error's selector; the calldata lookup before it finds nothing.
      vi.mocked(resolveABI).mockImplementation(async (_, options) => (options?.calldataSelector === noArgRevertData ? noArgErrorAbi : null));

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        eth_call: () => {
          throw {
            details: 'execution reverted',
            walk() { return this; },
            data: { data: noArgRevertData },
          };
        },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.failureType).toBe('revert');
      expect(result.diagnosis.decodedError).not.toBeNull();
      expect(result.diagnosis.decodedError!.errorName).toBe('TransferProhibited');
      expect(result.diagnosis.reason).toBe('TransferProhibited()');
    });
  });

  // ── 13. Reverted TX with no ABI and unresolvable error ────────────────
  describe('reverted TX with no ABI and unresolvable error', () => {
    it('returns raw hex as reason when error cannot be decoded', async () => {
      const txInfo = makeTxInfo({ status: 'reverted', data: '0xabcdef12' });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      // Random unknown error selector
      const unknownRevertData = '0xdeadbeef0000000000000000000000000000000000000000000000000000000000000001' as Hex;

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse({ status: '0x0' }),
        eth_call: () => {
          throw {
            details: 'execution reverted',
            walk() { return this; },
            data: { data: unknownRevertData },
          };
        },
      });

      const result = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.diagnosis.failureType).toBe('revert');
      expect(result.diagnosis.decodedError).toBeNull();
      // reason should be the raw hex data
      expect(result.diagnosis.reason).toBe(unknownRevertData);
    });
  });

  // ── 14. Wraps non-GIWAError exceptions ────────────────────────────────
  describe('error wrapping', () => {
    it('wraps non-GIWAError in TX_QUERY_FAILED', async () => {
      vi.mocked(getTransaction).mockRejectedValueOnce(new Error('unexpected RPC crash'));

      const client = createMockReadClient();

      try {
        await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
        expect.fail('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(GIWAError);
        expect((err as GIWAError).code).toBe(GIWAErrorCode.TX_QUERY_FAILED);
      }
    });

    it('keeps the message of a non-viem error', async () => {
      // Routing viem errors through shortMessage must not silently drop the detail of
      // errors that come from our own code or the runtime — those carry no request
      // detail, and a bare "Failed to diagnose transaction." is not actionable.
      vi.mocked(getTransaction).mockRejectedValueOnce(new Error('trace decode failed'));

      const client = createMockReadClient();

      try {
        await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
        expect.fail('should have thrown');
      } catch (err) {
        expect((err as GIWAError).message).toContain('trace decode failed');
      }
    });

    it('falls back to a generic message for a non-Error throw', async () => {
      vi.mocked(getTransaction).mockRejectedValueOnce('a bare string');

      const client = createMockReadClient();

      try {
        await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
        expect.fail('should have thrown');
      } catch (err) {
        expect((err as GIWAError).message).toBe('Failed to diagnose transaction.');
      }
    });

    it('uses viem shortMessage so the RPC URL and its API key stay out of the message', async () => {
      // viem's full `message` embeds "URL: <endpoint>" and the request body. When the
      // endpoint carries an API key (Alchemy, Infura, ...) that key would travel into
      // GIWAError.message and out through the CLI's --json output. `shortMessage` is
      // the one-line summary with no request detail, which is what every other action
      // in this package uses.
      const secretUrl = 'https://eth.example.invalid/v2/SUPER_SECRET_KEY_12345';
      const viemError = new HttpRequestError({
        url: secretUrl,
        body: { method: 'eth_getTransactionReceipt', params: [MOCK_TX_HASH] },
        details: 'fetch failed',
      });

      // Sanity check: the leak this guards against is real in viem's own message.
      expect(viemError.message).toContain('SUPER_SECRET_KEY_12345');

      vi.mocked(getTransaction).mockRejectedValueOnce(viemError);

      const client = createMockReadClient();

      try {
        await diagnoseTransaction(client, { hash: MOCK_TX_HASH });
        expect.fail('should have thrown');
      } catch (err) {
        const giwaError = err as GIWAError;
        expect(giwaError).toBeInstanceOf(GIWAError);
        expect(giwaError.code).toBe(GIWAErrorCode.TX_QUERY_FAILED);
        expect(giwaError.message).not.toContain('SUPER_SECRET_KEY_12345');
        expect(giwaError.message).not.toContain(secretUrl);
        expect(JSON.stringify(giwaError.toJSON())).not.toContain('SUPER_SECRET_KEY_12345');
        // The message must still say something useful.
        expect(giwaError.message).toContain('Diagnosis failed:');
      }
    });
  });

  // ── 15. TransactionInfo fields preserved ──────────────────────────────
  describe('TransactionInfo fields preserved', () => {
    it('spreads all TransactionInfo fields into result', async () => {
      const txInfo = makeTxInfo({ status: 'success' });
      vi.mocked(getTransaction).mockResolvedValueOnce(txInfo);

      const client = createMockReadClient({
        eth_getTransactionReceipt: () => makeReceiptResponse(),
      });

      const result: DiagnosedTransaction = await diagnoseTransaction(client, { hash: MOCK_TX_HASH });

      // All original fields should be present
      expect(result.hash).toBe(MOCK_TX_HASH);
      expect(result.from).toBe(MOCK_FROM);
      expect(result.to).toBe(MOCK_TO);
      expect(result.status).toBe('success');
      expect(result.diagnosis).toBeDefined();
    });
  });
});
