import { describe, it, expect } from 'vitest';
import type { Hash } from 'viem';
import { getAddress } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { createMockGIWAClient, createMockSmartGIWAClient, mockBlockResponse } from '../helpers/mock-transport';
import { transferErc20 } from '../../src/actions/transfer/transfer-erc20';

// Hardhat account #0 address (derived from the mock client's private key)
const SENDER_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const VALID_RECIPIENT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const VALID_TOKEN = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';

const TX_HASH = '0x' + 'ab'.repeat(32);

/**
 * Creates a mock GIWAClient whose RPC handlers simulate a successful
 * ERC-20 transfer: eth_call (simulateContract) succeeds, sendRawTransaction
 * returns a fake hash, and getTransactionReceipt returns a successful receipt.
 */
function createSuccessClient(overrides: Record<string, (...args: unknown[]) => unknown> = {}) {
  return createMockGIWAClient({
    eth_getTransactionCount: () => '0x0',
    // simulateContract uses eth_call under the hood
    eth_call: () =>
      '0x0000000000000000000000000000000000000000000000000000000000000001', // true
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
      to: VALID_TOKEN.toLowerCase(),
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

describe('transferErc20', () => {
  // ── Input validation: token address ───────────────────────────────

  describe('token address validation', () => {
    it('should throw TRANSFER_INVALID_ADDRESS for invalid token address', async () => {
      const client = createSuccessClient();

      try {
        await transferErc20(client, {
          token: 'bad-token' as `0x${string}`,
          to: VALID_RECIPIENT,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_ADDRESS);
        expect((error as GIWAError).details).toEqual(
          expect.objectContaining({ field: 'token' }),
        );
      }
    });

    it('should throw TRANSFER_INVALID_ADDRESS for malformed hex token address', async () => {
      const client = createSuccessClient();

      try {
        await transferErc20(client, {
          token: '0xINVALID' as `0x${string}`,
          to: VALID_RECIPIENT,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_ADDRESS);
        expect((error as GIWAError).details).toEqual(
          expect.objectContaining({ field: 'token' }),
        );
      }
    });
  });

  // ── Input validation: recipient address ───────────────────────────

  describe('recipient address validation', () => {
    it('should throw TRANSFER_INVALID_ADDRESS for invalid recipient address', async () => {
      const client = createSuccessClient();

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: 'bad-recipient' as `0x${string}`,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_ADDRESS);
        expect((error as GIWAError).details).toEqual(
          expect.objectContaining({ field: 'recipient' }),
        );
      }
    });

    it('should throw TRANSFER_INVALID_ADDRESS for malformed hex recipient', async () => {
      const client = createSuccessClient();

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: '0xINVALID' as `0x${string}`,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_ADDRESS);
        expect((error as GIWAError).details).toEqual(
          expect.objectContaining({ field: 'recipient' }),
        );
      }
    });
  });

  // ── Input validation: amount ──────────────────────────────────────

  describe('amount validation', () => {
    it('should throw TRANSFER_INVALID_AMOUNT for zero amount', async () => {
      const client = createSuccessClient();

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: 0n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_AMOUNT);
      }
    });

    it('should throw TRANSFER_INVALID_AMOUNT for negative amount', async () => {
      const client = createSuccessClient();

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: -1n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_AMOUNT);
      }
    });
  });

  // ── String amount (human-readable) ─────────────────────────────

  describe('string amount (human-readable)', () => {
    it('should resolve string amount via on-chain decimals + parseUnits', async () => {
      const client = createSuccessClient({
        // decimals() returns 6 (USDC)
        eth_call: (...args: unknown[]) => {
          const req = (args as unknown[])[0] as { data?: string };
          // decimals() selector = 0x313ce567
          if (req?.data?.startsWith('0x313ce567')) {
            return '0x0000000000000000000000000000000000000000000000000000000000000006';
          }
          // transfer() returns true
          return '0x0000000000000000000000000000000000000000000000000000000000000001';
        },
      });

      const result = await transferErc20(client, {
        token: VALID_TOKEN,
        to: VALID_RECIPIENT,
        amount: '1.5', // should resolve to 1500000n
      });

      expect(result.hash).toBe(TX_HASH);
      expect(result.receipt.status).toBe('success');
    });

    it('rejects an amount finer than the token decimals instead of rounding it, and sends nothing', async () => {
      // decimals() = 0: parseUnits would turn "1.5" into 2 tokens.
      let sent = false;
      const client = createSuccessClient({
        eth_call: () => '0x' + '00'.repeat(32),
        eth_sendRawTransaction: () => { sent = true; return TX_HASH; },
      });

      await expect(transferErc20(client, { token: VALID_TOKEN, to: VALID_RECIPIENT, amount: '1.5' }))
        .rejects.toMatchObject({ code: GIWAErrorCode.TRANSFER_INVALID_AMOUNT, message: expect.stringContaining('would be rounded') });
      expect(sent).toBe(false);
    });

    it('should throw TRANSFER_INVALID_AMOUNT for empty string amount', async () => {
      const client = createSuccessClient();

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: '',
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_AMOUNT);
      }
    });

    it('should re-throw GIWAError thrown during decimals resolution', async () => {
      const client = createSuccessClient();
      const inner = new GIWAError({ code: GIWAErrorCode.CONTRACT_CALL_FAILED, message: 'rpc down' });
      // Override readContract so the decimals() call throws a GIWAError
      client.publicClient.readContract = async () => { throw inner; };

      try {
        await transferErc20(client, { token: VALID_TOKEN, to: VALID_RECIPIENT, amount: '1.5' });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBe(inner);
      }
    });

    it('should throw TRANSFER_INVALID_AMOUNT for unparseable string amount', async () => {
      const client = createSuccessClient({
        eth_call: () => {
          // decimals() returns 6
          return '0x0000000000000000000000000000000000000000000000000000000000000006';
        },
      });

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: 'not-a-number',
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_AMOUNT);
      }
    });
  });

  // ── Success path ──────────────────────────────────────────────────

  describe('success path', () => {
    it('should return TransferResult with hash, receipt, from, to', async () => {
      const client = createSuccessClient();
      const result = await transferErc20(client, {
        token: VALID_TOKEN,
        to: VALID_RECIPIENT,
        amount: 1000000n,
      });

      expect(result.hash).toBe(TX_HASH);
      expect(result.receipt).toBeDefined();
      expect(result.receipt.status).toBe('success');
      expect(result.from).toBe(getAddress(SENDER_ADDRESS));
      expect(result.to).toBe(getAddress(VALID_RECIPIENT));
    });

    it('should call simulateContract before writeContract', async () => {
      const callOrder: string[] = [];

      const client = createMockGIWAClient({
        eth_getTransactionCount: () => '0x0',
        eth_call: (...args: unknown[]) => {
          callOrder.push('simulateContract');
          return '0x0000000000000000000000000000000000000000000000000000000000000001';
        },
        eth_sendRawTransaction: (...args: unknown[]) => {
          callOrder.push('writeContract');
          return TX_HASH;
        },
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
          to: VALID_TOKEN.toLowerCase(),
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
      });

      await transferErc20(client, {
        token: VALID_TOKEN,
        to: VALID_RECIPIENT,
        amount: 1000000n,
      });

      expect(callOrder).toEqual(['simulateContract', 'writeContract']);
    });
  });

  // ── Failure paths ─────────────────────────────────────────────────

  describe('failure paths', () => {
    it('should throw TRANSFER_FAILED when simulateContract reverts', async () => {
      const client = createSuccessClient({
        eth_call: () => {
          throw new Error('execution reverted: ERC20InsufficientBalance');
        },
      });

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_FAILED);
      }
    });

    it('should not call writeContract when simulateContract fails', async () => {
      let writeContractCalled = false;

      const client = createMockGIWAClient({
        eth_getTransactionCount: () => '0x0',
        eth_call: () => {
          throw new Error('execution reverted: ERC20InsufficientBalance');
        },
        eth_sendRawTransaction: () => {
          writeContractCalled = true;
          return TX_HASH;
        },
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
          to: VALID_TOKEN.toLowerCase(),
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
      });

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: 1000000n,
        });
      } catch {
        // expected
      }

      expect(writeContractCalled).toBe(false);
    });

    it('should throw TRANSFER_FAILED when receipt status is reverted', async () => {
      const client = createSuccessClient({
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
          to: VALID_TOKEN.toLowerCase(),
          transactionIndex: '0x0',
          type: '0x2',
        }),
        // The revert is confirmed against the sealed block before it is reported.
        eth_getBlockByHash: () => mockBlockResponse(),
      });

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_FAILED);
        expect((error as GIWAError).details).toEqual(
          expect.objectContaining({ hash: TX_HASH }),
        );
      }
    });

    it('should wrap unexpected viem errors in GIWAError with TRANSFER_FAILED', async () => {
      const viemError = new Error('RPC request failed');
      const client = createSuccessClient({
        eth_sendRawTransaction: () => {
          throw viemError;
        },
      });

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_FAILED);
        expect((error as GIWAError).cause).toBeDefined();
      }
    });

    it('should re-throw GIWAError without wrapping', async () => {
      const client = createSuccessClient();

      try {
        await transferErc20(client, {
          token: 'bad-token' as `0x${string}`,
          to: VALID_RECIPIENT,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        // It should be the original validation error, not wrapped in TRANSFER_FAILED
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_ADDRESS);
      }
    });

    it('should handle non-Error thrown values without cause', async () => {
      // Directly mock publicClient.simulateContract to throw a non-Error value,
      // bypassing viem's internal error wrapping.
      const client = createSuccessClient();
      client.publicClient.simulateContract = () => {
        throw 'string-error';
      };

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_FAILED);
        expect((error as GIWAError).cause).toBeUndefined();
      }
    });
  });

  // ── SmartAccount path ──────────────────────────────────────────────

  describe('SmartAccount path', () => {
    it('should transfer ERC-20 via bundlerClient sendUserOperation', async () => {
      const TX_HASH = ('0x' + 'ee'.repeat(32)) as Hash;
      const client = createMockSmartGIWAClient();

      const result = await transferErc20(client, {
        token: VALID_TOKEN,
        to: VALID_RECIPIENT,
        amount: 1000000n,
      });

      expect(result.hash).toBe(TX_HASH);
      expect(result.userOpHash).toBe('0x' + 'dd'.repeat(32));
      expect(result.receipt).toBeDefined();
      expect(result.to).toBe(getAddress(VALID_RECIPIENT));
    });

    it('should throw TRANSFER_FAILED when SmartAccount receipt is reverted', async () => {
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
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_FAILED);
      }
    });

    it('should wrap bundler errors in GIWAError with TRANSFER_FAILED', async () => {
      const client = createMockSmartGIWAClient({
        sendUserOperation: async () => { throw new Error('Bundler error'); },
      });

      try {
        await transferErc20(client, {
          token: VALID_TOKEN,
          to: VALID_RECIPIENT,
          amount: 1000000n,
        });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_FAILED);
        expect((error as GIWAError).cause).toBeDefined();
      }
    });

    it('should not call simulateContract for SmartAccount path', async () => {
      let simulateCalled = false;
      const client = createMockSmartGIWAClient();
      const originalSimulate = client.publicClient.simulateContract;
      client.publicClient.simulateContract = ((...args: unknown[]) => {
        simulateCalled = true;
        return (originalSimulate as Function)(...args);
      }) as typeof client.publicClient.simulateContract;

      await transferErc20(client, {
        token: VALID_TOKEN,
        to: VALID_RECIPIENT,
        amount: 1000000n,
      });

      expect(simulateCalled).toBe(false);
    });
  });
});
