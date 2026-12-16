import { describe, it, expect, vi } from 'vitest';
import { parseAbi, encodeFunctionResult } from 'viem';
import type { Hash } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import {
  createMockGIWAClient,
  createMockSmartGIWAClient,
  mockBlockResponse,
} from '../../helpers/mock-transport';
import { writeContract } from '../../../src/actions/contract/write-contract';

vi.mock('../../../src/actions/abi/resolve-abi', () => ({
  resolveABI: vi.fn().mockResolvedValue(null),
}));
import { resolveABI } from '../../../src/actions/abi/resolve-abi';

// Well-known addresses
const SENDER_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const VALID_CONTRACT = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const VALID_RECIPIENT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

// Standard ABI for testing
const testAbi = parseAbi([
  'function transfer(address,uint256) returns (bool)',
  'function deposit() payable',
]);

const TX_HASH = '0x' + 'ab'.repeat(32);

/**
 * Creates a mock GIWAClient with EOA path handlers for writeContract.
 * eth_call for simulateContract, eth_sendRawTransaction, eth_getTransactionReceipt.
 */
function createWriteClient(overrides: Record<string, (...args: unknown[]) => unknown> = {}) {
  return createMockGIWAClient({
    eth_getTransactionCount: () => '0x0',
    // simulateContract uses eth_call
    eth_call: () =>
      encodeFunctionResult({
        abi: testAbi,
        functionName: 'transfer',
        result: true,
      }),
    eth_sendRawTransaction: () => TX_HASH,
    eth_getTransactionReceipt: () => ({
      transactionHash: TX_HASH,
      blockHash: '0x' + 'bb'.repeat(32),
      blockNumber: '0x1',
      contractAddress: null,
      cumulativeGasUsed: '0xC350',
      effectiveGasPrice: '0x3B9ACA00',
      from: SENDER_ADDRESS.toLowerCase(),
      gasUsed: '0xC350',
      logs: [],
      logsBloom: '0x' + '00'.repeat(256),
      status: '0x1',
      to: VALID_CONTRACT.toLowerCase(),
      transactionIndex: '0x0',
      type: '0x2',
    }),
    eth_chainId: () => '0x164AE',
    eth_maxPriorityFeePerGas: () => '0x1',
    eth_estimateGas: () => '0xC350',
    eth_getBlockByNumber: () => ({
      baseFeePerGas: '0x3B9ACA00',
      number: '0x1',
      hash: '0x' + 'cc'.repeat(32),
      timestamp: '0x60000000',
      gasLimit: '0x1C9C380',
      gasUsed: '0xC350',
    }),
    ...overrides,
  });
}

describe('writeContract', () => {
  // ── EOA path ──────────────────────────────────────────────────────

  describe('EOA path', () => {
    it('should simulateContract -> writeContract -> waitForReceipt and return { hash, receipt }', async () => {
      const client = createWriteClient();

      const result = await writeContract(client, {
        address: VALID_CONTRACT,
        abi: testAbi,
        functionName: 'transfer',
        args: [VALID_RECIPIENT, 1000000n],
      });

      expect(result.hash).toBe(TX_HASH);
      expect(result.receipt).toBeDefined();
      expect(result.receipt.status).toBe('success');
    });

    it('should work with signature param instead of abi+functionName', async () => {
      const client = createWriteClient();

      const result = await writeContract(client, {
        address: VALID_CONTRACT,
        signature: 'transfer(address,uint256)',
        args: [VALID_RECIPIENT, 1000000n],
      });

      expect(result.hash).toBe(TX_HASH);
      expect(result.receipt).toBeDefined();
    });

    it('should pass value for payable functions', async () => {
      const client = createWriteClient({
        eth_call: () =>
          // deposit() returns void — ABI-encoded empty
          '0x',
      });

      const result = await writeContract(client, {
        address: VALID_CONTRACT,
        signature: 'function deposit() payable',
        value: 1000000000000000000n, // 1 ETH
      });

      expect(result.hash).toBe(TX_HASH);
      expect(result.receipt).toBeDefined();
    });
  });

  // ── SmartAccount path ─────────────────────────────────────────────

  describe('SmartAccount path', () => {
    it('should encodeFunctionData -> executeCall and return { hash, receipt }', async () => {
      const SMART_TX_HASH = ('0x' + 'ee'.repeat(32)) as Hash;
      const client = createMockSmartGIWAClient();

      const result = await writeContract(client, {
        address: VALID_CONTRACT,
        abi: testAbi,
        functionName: 'transfer',
        args: [VALID_RECIPIENT, 1000000n],
      });

      expect(result.hash).toBe(SMART_TX_HASH);
      expect(result.userOpHash).toBe('0x' + 'dd'.repeat(32));
      expect(result.receipt).toBeDefined();
    });

    it('should pass value to executeCall for payable functions', async () => {
      const client = createMockSmartGIWAClient();

      const result = await writeContract(client, {
        address: VALID_CONTRACT,
        signature: 'function deposit() payable',
        value: 1000000000000000000n,
      });

      expect(result.hash).toBeDefined();
      expect(result.receipt).toBeDefined();
    });

    it('should throw CONTRACT_WRITE_FAILED when receipt is reverted', async () => {
      const client = createMockSmartGIWAClient({
        waitForUserOperationReceipt: async () => ({
          receipt: {
            transactionHash: ('0x' + 'ee'.repeat(32)) as Hash,
            blockHash: ('0x' + 'bb'.repeat(32)) as Hash,
            status: 'reverted' as const,
          },
          userOpHash: ('0x' + 'dd'.repeat(32)) as Hash,
          success: false,
        }),
      });

      try {
        await writeContract(client, {
          address: VALID_CONTRACT,
          abi: testAbi,
          functionName: 'transfer',
          args: [VALID_RECIPIENT, 1000000n],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_WRITE_FAILED);
      }
    });
  });

  // ── Error handling ────────────────────────────────────────────────

  describe('error handling', () => {
    it('should throw CONTRACT_INVALID_ADDRESS for invalid address', async () => {
      const client = createWriteClient();

      try {
        await writeContract(client, {
          address: 'bad-addr' as `0x${string}`,
          abi: testAbi,
          functionName: 'transfer',
          args: [VALID_RECIPIENT, 1000000n],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_INVALID_ADDRESS);
      }
    });

    it('should throw CONTRACT_WRITE_FAILED when simulateContract reverts', async () => {
      const client = createWriteClient({
        eth_call: () => {
          throw new Error('execution reverted: ERC20InsufficientBalance');
        },
      });

      try {
        await writeContract(client, {
          address: VALID_CONTRACT,
          abi: testAbi,
          functionName: 'transfer',
          args: [VALID_RECIPIENT, 1000000n],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_WRITE_FAILED);
      }
    });

    it('should throw CONTRACT_WRITE_FAILED when receipt status is reverted (EOA)', async () => {
      const client = createWriteClient({
        eth_getTransactionReceipt: () => ({
          transactionHash: TX_HASH,
          blockHash: '0x' + 'bb'.repeat(32),
          blockNumber: '0x1',
          contractAddress: null,
          cumulativeGasUsed: '0xC350',
          effectiveGasPrice: '0x3B9ACA00',
          from: SENDER_ADDRESS.toLowerCase(),
          gasUsed: '0xC350',
          logs: [],
          logsBloom: '0x' + '00'.repeat(256),
          status: '0x0', // reverted
          to: VALID_CONTRACT.toLowerCase(),
          transactionIndex: '0x0',
          type: '0x2',
        }),
        // The revert is confirmed against the sealed block before it is reported.
        eth_getBlockByHash: () => mockBlockResponse(),
      });

      try {
        await writeContract(client, {
          address: VALID_CONTRACT,
          abi: testAbi,
          functionName: 'transfer',
          args: [VALID_RECIPIENT, 1000000n],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_WRITE_FAILED);
      }
    });

    it('should re-throw GIWAError without wrapping', async () => {
      const client = createWriteClient();

      try {
        await writeContract(client, {
          address: 'invalid' as `0x${string}`,
          abi: testAbi,
          functionName: 'transfer',
          args: [VALID_RECIPIENT, 1000000n],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_INVALID_ADDRESS);
      }
    });

    it('should throw CONTRACT_WRITE_FAILED when no abi, signature, or autoResolve', async () => {
      const client = createWriteClient();

      try {
        await writeContract(client, { address: VALID_CONTRACT });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_WRITE_FAILED);
        expect((error as GIWAError).message).toMatch(/ABI or function signature required/);
      }
    });

    it('should resolve ABI via autoResolve and execute write', async () => {
      vi.mocked(resolveABI).mockResolvedValueOnce(testAbi);
      const client = createWriteClient();

      const result = await writeContract(client, {
        address: VALID_CONTRACT,
        functionName: 'transfer',
        args: [VALID_RECIPIENT, 1000000n],
        autoResolve: true,
      });

      expect(resolveABI).toHaveBeenCalled();
      expect(result.hash).toBe(TX_HASH);
    });

    it('should throw CONTRACT_WRITE_FAILED for negative value', async () => {
      const client = createWriteClient();

      try {
        await writeContract(client, {
          address: VALID_CONTRACT,
          signature: 'transfer(address,uint256)',
          args: [VALID_RECIPIENT, 1000000n],
          value: -1n,
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_WRITE_FAILED);
        expect((error as GIWAError).message).toMatch(/non-negative/);
      }
    });

    it('should throw CONTRACT_WRITE_FAILED when abi provided but no functionName', async () => {
      const client = createWriteClient();

      try {
        await writeContract(client, {
          address: VALID_CONTRACT,
          abi: testAbi,
          // no functionName
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_WRITE_FAILED);
        expect((error as GIWAError).message).toMatch(/functionName is required/);
      }
    });

    it('should throw CONTRACT_WRITE_FAILED when walletClient is missing (non-bundler, non-wallet)', async () => {
      const client = createWriteClient();
      // Simulate a client with no bundlerClient and no walletClient
      (client as unknown as Record<string, unknown>).walletClient = undefined;

      try {
        await writeContract(client, {
          address: VALID_CONTRACT,
          signature: 'transfer(address,uint256)',
          args: [VALID_RECIPIENT, 1000000n],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_WRITE_FAILED);
        expect((error as GIWAError).message).toMatch(/Wallet client is required/);
      }
    });

    it('should handle non-Error thrown values without cause', async () => {
      const client = createWriteClient();
      client.publicClient.simulateContract = () => {
        throw 'string-error';
      };

      try {
        await writeContract(client, {
          address: VALID_CONTRACT,
          abi: testAbi,
          functionName: 'transfer',
          args: [VALID_RECIPIENT, 1000000n],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_WRITE_FAILED);
        expect((error as GIWAError).cause).toBeUndefined();
      }
    });
  });
});
