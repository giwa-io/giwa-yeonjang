import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Hash, Address, Hex } from 'viem';
import {
  encodeFunctionData,
  encodeEventTopics,
  getAddress,
  padHex,
  toHex,
} from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';

// Mock resolveABI so we can inject errors from inside the try block
vi.mock('../../src/actions/abi', () => ({
  resolveABI: vi.fn().mockResolvedValue(null),
}));
import { erc20Abi } from '../../src/resources/erc20-abi';
import { createMockGIWAClient } from '../helpers/mock-transport';
import { decodeTransactionInfo, getTransaction } from '../../src/actions/transaction/get-transaction';
import type { TransactionInfo } from '../../src/actions/transaction/types';

// ── Constants ──────────────────────────────────────────────────────────────

const MOCK_TX_HASH = ('0x' + 'aa'.repeat(32)) as Hash;
const MOCK_BLOCK_HASH = ('0x' + 'bb'.repeat(32)) as Hash;
const MOCK_FROM = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Address;
const MOCK_TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Address;
const MOCK_TOKEN = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as Address;
const MOCK_BLOCK_NUMBER = '0x1' as Hex;
const MOCK_TIMESTAMP = '0x60000000' as Hex; // 1610612736

// ── Mock RPC response factories ────────────────────────────────────────────

function makeTxResponse(overrides: Record<string, unknown> = {}) {
  return {
    hash: MOCK_TX_HASH,
    blockHash: MOCK_BLOCK_HASH,
    blockNumber: MOCK_BLOCK_NUMBER,
    from: MOCK_FROM.toLowerCase(),
    to: MOCK_TO.toLowerCase(),
    value: '0xDE0B6B3A7640000', // 1 ETH in wei
    gas: '0x5208',
    gasPrice: '0x3B9ACA00',
    input: '0x',
    nonce: '0x0',
    transactionIndex: '0x0',
    type: '0x2',
    maxFeePerGas: '0x77359400',
    maxPriorityFeePerGas: '0x1',
    chainId: '0x164AE',
    v: '0x0',
    r: '0x' + '00'.repeat(32),
    s: '0x' + '00'.repeat(32),
    ...overrides,
  };
}

function makeReceiptResponse(overrides: Record<string, unknown> = {}) {
  return {
    transactionHash: MOCK_TX_HASH,
    blockHash: MOCK_BLOCK_HASH,
    blockNumber: MOCK_BLOCK_NUMBER,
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

function makeBlockResponse(overrides: Record<string, unknown> = {}) {
  return {
    hash: MOCK_BLOCK_HASH,
    number: MOCK_BLOCK_NUMBER,
    timestamp: MOCK_TIMESTAMP,
    parentHash: '0x' + '00'.repeat(32),
    nonce: '0x0000000000000000',
    sha3Uncles: '0x' + '00'.repeat(32),
    logsBloom: '0x' + '00'.repeat(256),
    transactionsRoot: '0x' + '00'.repeat(32),
    stateRoot: '0x' + '00'.repeat(32),
    receiptsRoot: '0x' + '00'.repeat(32),
    miner: MOCK_FROM,
    difficulty: '0x0',
    totalDifficulty: '0x0',
    extraData: '0x',
    size: '0x100',
    gasLimit: '0x1C9C380',
    gasUsed: '0x5208',
    mixHash: '0x' + '00'.repeat(32),
    transactions: [MOCK_TX_HASH],
    uncles: [],
    baseFeePerGas: '0x3B9ACA00',
    ...overrides,
  };
}

// ── Build calldata for ERC-20 transfer(address, uint256) ──────────────────

const ERC20_TRANSFER_CALLDATA = encodeFunctionData({
  abi: erc20Abi,
  functionName: 'transfer',
  args: [MOCK_TO, 1000000n],
});

// Selector is first 4 bytes
const ERC20_TRANSFER_SELECTOR = ERC20_TRANSFER_CALLDATA.slice(0, 10) as Hex; // '0x' + 4 bytes = 10 chars

// ── Build mock Transfer event log ─────────────────────────────────────────

const TRANSFER_TOPICS = encodeEventTopics({
  abi: erc20Abi,
  eventName: 'Transfer',
  args: {
    from: MOCK_FROM,
    to: MOCK_TO,
  },
});

// value encoded as non-indexed (data field): padded uint256
const TRANSFER_VALUE_HEX = padHex(toHex(1000000n), { size: 32 });

function makeTransferLog(logIndex = 0) {
  return {
    address: MOCK_TOKEN.toLowerCase(),
    topics: TRANSFER_TOPICS,
    data: TRANSFER_VALUE_HEX,
    logIndex: toHex(logIndex),
    blockHash: MOCK_BLOCK_HASH,
    blockNumber: MOCK_BLOCK_NUMBER,
    transactionHash: MOCK_TX_HASH,
    transactionIndex: '0x0',
    removed: false,
  };
}

// Unknown event (won't match erc20Abi)
function makeUnknownLog(logIndex = 1) {
  return {
    address: MOCK_TOKEN.toLowerCase(),
    topics: ['0x' + 'cc'.repeat(32)] as Hex[],
    data: '0x',
    logIndex: toHex(logIndex),
    blockHash: MOCK_BLOCK_HASH,
    blockNumber: MOCK_BLOCK_NUMBER,
    transactionHash: MOCK_TX_HASH,
    transactionIndex: '0x0',
    removed: false,
  };
}

// ── Test suites ────────────────────────────────────────────────────────────

describe('getTransaction', () => {

  // ── Mined transaction: all fields present ─────────────────
  describe('mined transaction - all fields present', () => {
    function createMinedClient(txOverrides = {}, receiptOverrides = {}) {
      return createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse(txOverrides),
        eth_getTransactionReceipt: () => makeReceiptResponse(receiptOverrides),
        eth_getBlockByHash: () => makeBlockResponse(),
      });
    }

    it('returns hash, from, to, valueWei, valueEth, status, blockNumber, blockHash, timestamp, datetime, gasLimit, gasUsed, effectiveGasPrice, data', async () => {
      const client = createMinedClient();
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.hash).toBe(MOCK_TX_HASH);
      // viem returns addresses as-is from custom transport (no checksum normalization)
      expect(result.from.toLowerCase()).toBe(MOCK_FROM.toLowerCase());
      expect(result.to?.toLowerCase()).toBe(MOCK_TO.toLowerCase());
      expect(result.nonce).toBe(0);
      expect(result.valueWei).toBe(1000000000000000000n); // 1 ETH
      expect(result.valueEth).toBe('1');
      expect(result.status).toBe('success');
      expect(result.blockNumber).toBe(1n);
      expect(result.blockHash).toBe(MOCK_BLOCK_HASH);
      expect(typeof result.timestamp).toBe('bigint');
      expect(result.datetime).not.toBeNull();
      expect(result.datetime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(result.gasLimit).toBe(0x5208n);
      expect(result.gasUsed).toBe(0x5208n);
      expect(result.effectiveGasPrice).toBe(0x3B9ACA00n);
      expect(result.data).toBe('0x');
    });

    it("status is 'success' for receipt.status === 'success'", async () => {
      const client = createMinedClient({}, { status: '0x1' });
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.status).toBe('success');
    });

    it("status is 'reverted' for receipt.status === 'reverted'", async () => {
      const client = createMinedClient({}, { status: '0x0' });
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.status).toBe('reverted');
    });
  });

  // ── Pending transaction ────────────────────────────────────
  describe('pending transaction', () => {
    function createPendingClient() {
      return createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ blockHash: null, blockNumber: null }),
        // viem throws TransactionReceiptNotFoundError when receipt is null
        eth_getTransactionReceipt: () => null,
      });
    }

    it('receipt fields are null (gasUsed, effectiveGasPrice, blockNumber, blockHash, timestamp, datetime, logs)', async () => {
      const client = createPendingClient();
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.gasUsed).toBeNull();
      expect(result.effectiveGasPrice).toBeNull();
      expect(result.blockNumber).toBeNull();
      expect(result.blockHash).toBeNull();
      expect(result.timestamp).toBeNull();
      expect(result.datetime).toBeNull();
      expect(result.logs).toBeNull();
    });

    it("status is 'pending'", async () => {
      const client = createPendingClient();
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.status).toBe('pending');
    });
  });

  // ── Flashblocks preconfirmation ────────────────────────────────────
  //
  // Reproduces what the public GIWA Sepolia RPC returns for a transaction the
  // sequencer has preconfirmed but whose block is not sealed: the tx and receipt
  // carry a block number and a provisional block hash, and looking that hash up
  // returns null. This used to fail the whole query with TX_QUERY_FAILED.
  describe('preconfirmed transaction (Flashblocks)', () => {
    const PROVISIONAL_HASH = ('0x' + 'dd'.repeat(32)) as Hash;

    function createPreconfirmedClient(txOverrides: Record<string, unknown> = {}) {
      return createMockGIWAClient({
        eth_getTransactionByHash: () =>
          makeTxResponse({ blockHash: PROVISIONAL_HASH, blockTimestamp: MOCK_TIMESTAMP, ...txOverrides }),
        eth_getTransactionReceipt: () => makeReceiptResponse({ blockHash: PROVISIONAL_HASH }),
        eth_getBlockByHash: () => null,
      });
    }

    it('returns the transaction instead of failing on the unsealed block', async () => {
      const result = await getTransaction(createPreconfirmedClient(), { hash: MOCK_TX_HASH });

      expect(result.inclusion).toBe('preconfirmed');
      expect(result.status).toBe('success');
      expect(result.blockNumber).toBe(1n);
      expect(result.gasUsed).toBe(0x5208n);
    });

    it('omits the provisional block hash', async () => {
      const result = await getTransaction(createPreconfirmedClient(), { hash: MOCK_TX_HASH });
      expect(result.blockHash).toBeNull();
    });

    it('takes the timestamp from the transaction when the block is unavailable', async () => {
      const result = await getTransaction(createPreconfirmedClient(), { hash: MOCK_TX_HASH });
      expect(result.timestamp).toBe(BigInt(MOCK_TIMESTAMP));
      expect(result.datetime).toBe(new Date(Number(BigInt(MOCK_TIMESTAMP)) * 1000).toISOString());
    });

    it('leaves the timestamp null when the node does not provide blockTimestamp', async () => {
      const result = await getTransaction(
        createPreconfirmedClient({ blockTimestamp: undefined }),
        { hash: MOCK_TX_HASH },
      );
      expect(result.timestamp).toBeNull();
      expect(result.datetime).toBeNull();
    });

    it("does not use the transaction's timestamp when the receipt is at another height", async () => {
      // Transaction read at N (=1), receipt re-preconfirmed at N+1: the
      // transaction's blockTimestamp belongs to N, not to the reported block.
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () =>
          makeTxResponse({ blockHash: PROVISIONAL_HASH, blockTimestamp: MOCK_TIMESTAMP }),
        eth_getTransactionReceipt: () => makeReceiptResponse({ blockHash: PROVISIONAL_HASH, blockNumber: '0x2' }),
        eth_getBlockByHash: () => null,
      });
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.blockNumber).toBe(2n);
      expect(result.timestamp).toBeNull();
      expect(result.datetime).toBeNull();
    });

    it("does not join the receipt's height to the transaction's hash", async () => {
      // The receipt (newer, height 2) has no block hash; the transaction (height 1)
      // has one. Falling back field by field would look up block 1 and call it sealed.
      const blockLookup = vi.fn(() => makeBlockResponse());
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ blockHash: MOCK_BLOCK_HASH }),
        eth_getTransactionReceipt: () => makeReceiptResponse({ blockHash: null, blockNumber: '0x2' }),
        eth_getBlockByHash: blockLookup,
      });
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.blockNumber).toBe(2n);
      expect(result.inclusion).toBe('preconfirmed');
      expect(result.blockHash).toBeNull();
      expect(blockLookup).not.toHaveBeenCalled();
    });

    it('takes the height from the block when the receipt leaves it out', async () => {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse(),
        eth_getTransactionReceipt: () => makeReceiptResponse({ blockNumber: null }),
        eth_getBlockByHash: () => makeBlockResponse(),
      });
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.blockNumber).toBe(BigInt(makeBlockResponse().number));
      expect(result.inclusion).toBe('sealed');
    });

    it('fails on a receipt whose height cannot be determined, rather than call it pending', async () => {
      // "pending" with a reverted status would let tx diagnose replay at the latest block.
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse(),
        eth_getTransactionReceipt: () => makeReceiptResponse({ blockNumber: null, blockHash: null, status: '0x0' }),
      });
      await expect(getTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.TX_QUERY_FAILED,
      });
    });

    it("is not 'sealed' when no block hash came back at all", async () => {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ blockHash: null }),
        eth_getTransactionReceipt: () => makeReceiptResponse({ blockHash: null }),
      });
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.inclusion).toBe('preconfirmed');
    });

    it("reports 'sealed' once the block exists", async () => {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse(),
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_getBlockByHash: () => makeBlockResponse(),
      });
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.inclusion).toBe('sealed');
      expect(result.blockHash).toBe(MOCK_BLOCK_HASH);
    });

    it("reports 'pending' when the transaction has no block", async () => {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ blockHash: null, blockNumber: null }),
        eth_getTransactionReceipt: () => null,
      });
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.inclusion).toBe('pending');
    });

    it('uses the receipt block when the block was sealed between the two lookups', async () => {
      // The transaction was read while preconfirmed (provisional hash); by the time
      // the receipt was read the block had sealed. Status and logs come from the
      // sealed receipt, so inclusion and blockHash must describe that block too.
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ blockHash: PROVISIONAL_HASH }),
        eth_getTransactionReceipt: () => makeReceiptResponse({ blockHash: MOCK_BLOCK_HASH }),
        eth_getBlockByHash: (hash) => (hash === MOCK_BLOCK_HASH ? makeBlockResponse() : null),
      });
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.inclusion).toBe('sealed');
      expect(result.blockHash).toBe(MOCK_BLOCK_HASH);
    });

    it('still fails on block lookup errors other than not-found', async () => {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse(),
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_getBlockByHash: () => { throw new Error('upstream unavailable'); },
      });
      await expect(getTransaction(client, { hash: MOCK_TX_HASH })).rejects.toMatchObject({
        code: GIWAErrorCode.TX_QUERY_FAILED,
      });
    });
  });

  // ── Error cases ────────────────────────────────────────────
  describe('error cases', () => {
    it('explains that a just-sent transaction may not be visible yet', async () => {
      const client = createMockGIWAClient({ eth_getTransactionByHash: () => null });
      await expect(getTransaction(client, { hash: MOCK_TX_HASH })).rejects.toThrow(
        /may not have reached this node yet/,
      );
    });

    it('throws GIWAError with code TX_NOT_FOUND for non-existent hash', async () => {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => null,
      });

      await expect(getTransaction(client, { hash: MOCK_TX_HASH })).rejects.toThrow(GIWAError);

      try {
        await getTransaction(client, { hash: MOCK_TX_HASH });
      } catch (err) {
        expect(err).toBeInstanceOf(GIWAError);
        expect((err as GIWAError).code).toBe(GIWAErrorCode.TX_NOT_FOUND);
      }
    });

    it('throws GIWAError with code TX_QUERY_FAILED for generic RPC error', async () => {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => { throw new Error('RPC connection refused'); },
      });

      await expect(getTransaction(client, { hash: MOCK_TX_HASH })).rejects.toThrow(GIWAError);

      try {
        await getTransaction(client, { hash: MOCK_TX_HASH });
      } catch (err) {
        expect(err).toBeInstanceOf(GIWAError);
        expect((err as GIWAError).code).toBe(GIWAErrorCode.TX_QUERY_FAILED);
      }
    });

    it('TX_QUERY_FAILED message includes viem shortMessage from BaseError', async () => {
      // viem's custom transport wraps handler errors into BaseError (with shortMessage).
      // Verify the final GIWAError message contains that shortMessage.
      const { BaseError } = await import('viem');
      // BaseError first arg IS the shortMessage
      const viemError = new BaseError('gas too low');
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => { throw viemError; },
      });

      try {
        await getTransaction(client, { hash: MOCK_TX_HASH });
        expect.fail('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(GIWAError);
        expect((err as GIWAError).code).toBe(GIWAErrorCode.TX_QUERY_FAILED);
        expect((err as GIWAError).message).toContain('gas too low');
      }
    });

    it('re-throws GIWAError from inside try block (via resolveABI)', async () => {
      // resolveABI is mocked: make it throw a GIWAError, which must pass through unchanged
      const { resolveABI } = await import('../../src/actions/abi');
      const preExisting = new GIWAError({
        code: GIWAErrorCode.TX_NOT_FOUND,
        message: 'injected error',
      });
      vi.mocked(resolveABI).mockRejectedValueOnce(preExisting);

      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ input: ERC20_TRANSFER_CALLDATA }),
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_getBlockByHash: () => makeBlockResponse(),
      });

      try {
        await getTransaction(client, { hash: MOCK_TX_HASH, autoResolve: true });
        expect.fail('should have thrown');
      } catch (err) {
        expect(err).toBe(preExisting);
      }
    });

    it('uses generic message when non-BaseError is thrown inside try block (via resolveABI)', async () => {
      // resolveABI throws a plain Error (not BaseError, not GIWAError): the generic message applies
      const { resolveABI } = await import('../../src/actions/abi');
      vi.mocked(resolveABI).mockRejectedValueOnce(new Error('plain error'));

      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ input: ERC20_TRANSFER_CALLDATA }),
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_getBlockByHash: () => makeBlockResponse(),
      });

      try {
        await getTransaction(client, { hash: MOCK_TX_HASH, autoResolve: true });
        expect.fail('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(GIWAError);
        expect((err as GIWAError).code).toBe(GIWAErrorCode.TX_QUERY_FAILED);
        expect((err as GIWAError).message).toBe('Failed to query transaction.');
        expect((err as GIWAError).cause).toBeInstanceOf(Error);
      }
    });

    it('wraps cause as undefined when non-Error value is thrown (via resolveABI)', async () => {
      const { resolveABI } = await import('../../src/actions/abi');
      vi.mocked(resolveABI).mockRejectedValueOnce('string error');

      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ input: ERC20_TRANSFER_CALLDATA }),
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_getBlockByHash: () => makeBlockResponse(),
      });

      try {
        await getTransaction(client, { hash: MOCK_TX_HASH, autoResolve: true });
        expect.fail('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(GIWAError);
        expect((err as GIWAError).code).toBe(GIWAErrorCode.TX_QUERY_FAILED);
        expect((err as GIWAError).cause).toBeUndefined();
      }
    });

    it('re-throws receipt error when it is not TransactionReceiptNotFoundError', async () => {
      const { resolveABI } = await import('../../src/actions/abi');
      vi.mocked(resolveABI).mockResolvedValueOnce(null);

      // Transaction succeeds, receipt throws a generic error (viem wraps it)
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse(),
        eth_getTransactionReceipt: () => { throw new Error('receipt RPC failure'); },
        eth_getBlockByHash: () => makeBlockResponse(),
      });

      try {
        await getTransaction(client, { hash: MOCK_TX_HASH });
        expect.fail('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(GIWAError);
        expect((err as GIWAError).code).toBe(GIWAErrorCode.TX_QUERY_FAILED);
      }
    });
  });

afterEach(() => {
  vi.restoreAllMocks();
});

  // ── Contract creation with autoResolve (skips resolveABI when to is null)
  describe('contract creation with autoResolve', () => {
    it('skips resolveABI when tx.to is null even with autoResolve=true', async () => {
      const { resolveABI } = await import('../../src/actions/abi');
      vi.mocked(resolveABI).mockClear();

      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({
          to: null,
          input: '0x6080604052' + '00'.repeat(28), // mock contract creation bytecode
        }),
        eth_getTransactionReceipt: () => makeReceiptResponse({ to: null }),
        eth_getBlockByHash: () => makeBlockResponse(),
      });

      const result = await getTransaction(client, { hash: MOCK_TX_HASH, autoResolve: true });

      expect(result.to).toBeNull();
      expect(result.decodedCall).toBeNull();
      expect(resolveABI).not.toHaveBeenCalled();
    });
  });

  // ── Calldata decoding ──────────────────────────────────────
  describe('calldata decoding', () => {
    function createMinedClientWithInput(input: Hex, abi?: typeof erc20Abi) {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ input, to: MOCK_TOKEN.toLowerCase() }),
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_getBlockByHash: () => makeBlockResponse(),
      });
      return { client, abi };
    }

    it("resolves ABI with undefined calldataSelector when input is '0x' and autoResolve=true", async () => {
      const { resolveABI } = await import('../../src/actions/abi');
      vi.mocked(resolveABI).mockResolvedValueOnce(null);

      // input='0x' (plain ETH send), autoResolve=true → calldataSelector should be undefined
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ input: '0x', to: MOCK_TOKEN.toLowerCase() }),
        eth_getTransactionReceipt: () => makeReceiptResponse(),
        eth_getBlockByHash: () => makeBlockResponse(),
      });

      const result = await getTransaction(client, { hash: MOCK_TX_HASH, autoResolve: true });

      // resolveABI should have been called with undefined calldataSelector
      expect(resolveABI).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ calldataSelector: undefined }),
      );
      expect(result.decodedCall).toBeNull();
    });

    it('decodedCall is null when no abi provided', async () => {
      const { client } = createMinedClientWithInput(ERC20_TRANSFER_CALLDATA);
      const result = await getTransaction(client, { hash: MOCK_TX_HASH });
      expect(result.decodedCall).toBeNull();
    });

    it("decodedCall is null for plain ETH transfer (input = '0x')", async () => {
      const { client } = createMinedClientWithInput('0x', erc20Abi);
      const result = await getTransaction(client, { hash: MOCK_TX_HASH, abi: erc20Abi });
      expect(result.decodedCall).toBeNull();
    });

    it("decodedCall is null when abi doesn't match calldata", async () => {
      // Use some random calldata that won't match erc20Abi
      const randomCalldata = '0xdeadbeef' + '00'.repeat(32) as Hex;
      const { client } = createMinedClientWithInput(randomCalldata, erc20Abi);
      const result = await getTransaction(client, { hash: MOCK_TX_HASH, abi: erc20Abi });
      expect(result.decodedCall).toBeNull();
    });

    it('decodedCall has functionName, args, selector when abi matches', async () => {
      const { client } = createMinedClientWithInput(ERC20_TRANSFER_CALLDATA, erc20Abi);
      const result = await getTransaction(client, { hash: MOCK_TX_HASH, abi: erc20Abi });

      expect(result.decodedCall).not.toBeNull();
      expect(result.decodedCall!.functionName).toBe('transfer');
      // decodeFunctionData returns checksummed addresses
      const decodedArgs = result.decodedCall!.args as [Address, bigint];
      expect(decodedArgs[0].toLowerCase()).toBe(MOCK_TO.toLowerCase());
      expect(decodedArgs[1]).toBe(1000000n);
      expect(result.decodedCall!.selector).toBe(ERC20_TRANSFER_SELECTOR);
    });

    it('decodedCall.inputs uses empty string name when ABI input has no name', async () => {
      // Minimal ABI without named inputs (like what 4byte.directory returns)
      const unnamedAbi = [
        {
          type: 'function' as const,
          name: 'transfer',
          inputs: [{ type: 'address' as const }, { type: 'uint256' as const }],
          outputs: [{ type: 'bool' as const }],
          stateMutability: 'nonpayable' as const,
        },
      ];
      const { client } = createMinedClientWithInput(ERC20_TRANSFER_CALLDATA);
      const result = await getTransaction(client, {
        hash: MOCK_TX_HASH,
        abi: unnamedAbi as typeof erc20Abi,
      });

      expect(result.decodedCall).not.toBeNull();
      expect(result.decodedCall!.inputs[0].name).toBe('');
      expect(result.decodedCall!.inputs[1].name).toBe('');
    });
  });

  // ── Event log decoding ─────────────────────────────────────
  describe('event log decoding', () => {
    it('logs is array of RawLog when no abi provided', async () => {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ input: ERC20_TRANSFER_CALLDATA }),
        eth_getTransactionReceipt: () => makeReceiptResponse({ logs: [makeTransferLog(0)] }),
        eth_getBlockByHash: () => makeBlockResponse(),
      });

      const result = await getTransaction(client, { hash: MOCK_TX_HASH });

      expect(result.logs).not.toBeNull();
      expect(result.logs!.length).toBe(1);
      const log = result.logs![0];
      // RawLog has topics and data fields
      expect('topics' in log).toBe(true);
      expect('data' in log).toBe(true);
      expect('eventName' in log).toBe(false);
    });

    it('logs contains DecodedLog entries for matching events', async () => {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ input: ERC20_TRANSFER_CALLDATA }),
        eth_getTransactionReceipt: () => makeReceiptResponse({ logs: [makeTransferLog(0)] }),
        eth_getBlockByHash: () => makeBlockResponse(),
      });

      const result = await getTransaction(client, { hash: MOCK_TX_HASH, abi: erc20Abi });

      expect(result.logs).not.toBeNull();
      expect(result.logs!.length).toBe(1);
      const log = result.logs![0];
      // DecodedLog has eventName, args, address, logIndex
      expect('eventName' in log).toBe(true);
      expect((log as { eventName: string }).eventName).toBe('Transfer');
      expect('args' in log).toBe(true);
      expect(log.address).toBeDefined();
      expect(log.logIndex).toBe(0);
    });

    it('unmatched logs stay as RawLog in the array', async () => {
      const client = createMockGIWAClient({
        eth_getTransactionByHash: () => makeTxResponse({ input: ERC20_TRANSFER_CALLDATA }),
        eth_getTransactionReceipt: () => makeReceiptResponse({
          logs: [makeTransferLog(0), makeUnknownLog(1)],
        }),
        eth_getBlockByHash: () => makeBlockResponse(),
      });

      const result = await getTransaction(client, { hash: MOCK_TX_HASH, abi: erc20Abi });

      expect(result.logs).not.toBeNull();
      expect(result.logs!.length).toBe(2);

      const first = result.logs![0];
      const second = result.logs![1];

      // First log should be decoded (Transfer event)
      expect('eventName' in first).toBe(true);
      expect((first as { eventName: string }).eventName).toBe('Transfer');

      // Second log should remain as RawLog
      expect('topics' in second).toBe(true);
      expect('eventName' in second).toBe(false);
    });
  });
});

describe('decodeTransactionInfo', () => {
  const info = (overrides: Partial<TransactionInfo>) => ({
    hash: ('0x' + 'aa'.repeat(32)) as Hash, from: ('0x' + '11'.repeat(20)) as Address, to: ('0x' + '22'.repeat(20)) as Address,
    nonce: 0, valueWei: 0n, valueEth: '0', status: 'success', inclusion: 'sealed', blockNumber: 1n,
    blockHash: ('0x' + 'bb'.repeat(32)) as Hash, timestamp: null, datetime: null, gasLimit: 21000n, gasUsed: 21000n,
    effectiveGasPrice: 1n, data: '0x', decodedCall: null, logs: [], ...overrides,
  }) as TransactionInfo;
  const transferLog = {
    address: ('0x' + '22'.repeat(20)) as Address,
    topics: [
      '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
      ('0x' + '00'.repeat(12) + '11'.repeat(20)) as Hex,
      ('0x' + '00'.repeat(12) + '33'.repeat(20)) as Hex,
    ] as Hex[],
    data: ('0x' + '00'.repeat(31) + '05') as Hex,
    logIndex: 0,
  };

  it('decodes the calldata and raw logs of a transaction read without an ABI', () => {
    const decoded = decodeTransactionInfo(info({
      data: ('0xa9059cbb' + '00'.repeat(12) + '33'.repeat(20) + '00'.repeat(31) + '05') as Hex,
      logs: [transferLog],
    }), erc20Abi);
    expect(decoded.decodedCall).toMatchObject({ functionName: 'transfer' });
    expect(decoded.logs).toEqual([expect.objectContaining({ eventName: 'Transfer', logIndex: 0 })]);
  });

  it('keeps a pending transaction without logs at null logs', () => {
    expect(decodeTransactionInfo(info({ logs: null }), erc20Abi).logs).toBeNull();
  });
});
