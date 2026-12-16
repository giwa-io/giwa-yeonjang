import { describe, it, expect, vi } from 'vitest';
import { parseEther, getAddress } from 'viem';
import type { Hash, TransactionReceipt } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { createMockGIWAClient, createMockSmartGIWAClient, mockBlockResponse, mockBundleReceipt, spyOnReceiptWaiter } from '../helpers/mock-transport';
import { transferEth } from '../../src/actions/transfer/transfer-eth';

// Hardhat account #0 address (derived from the mock client's private key)
const SENDER_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const VALID_RECIPIENT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

/**
 * Creates a mock GIWAClient whose RPC handlers simulate a successful
 * ETH transfer: sendRawTransaction returns a fake hash, getTransactionReceipt
 * returns a successful receipt, and getTransactionCount returns 0.
 */
function createSuccessClient(overrides: Record<string, (...args: unknown[]) => unknown> = {}) {
  const TX_HASH = '0x' + 'ab'.repeat(32);
  return createMockGIWAClient({
    eth_getTransactionCount: () => '0x0',
    eth_sendRawTransaction: () => TX_HASH,
    eth_getTransactionReceipt: () => ({
      transactionHash: TX_HASH,
      blockHash: '0x' + 'bb'.repeat(32),
      blockNumber: '0x1',
      contractAddress: null,
      cumulativeGasUsed: '0x5208',
      effectiveGasPrice: '0x3B9ACA00',
      from: SENDER_ADDRESS.toLowerCase(),
      gasUsed: '0x5208',
      logs: [],
      logsBloom: '0x' + '00'.repeat(256),
      status: '0x1',
      to: VALID_RECIPIENT.toLowerCase(),
      transactionIndex: '0x0',
      type: '0x2',
    }),
    eth_chainId: () => '0x164AE',
    eth_maxPriorityFeePerGas: () => '0x1',
    eth_estimateGas: () => '0x5208',
    eth_getBlockByNumber: () => ({
      baseFeePerGas: '0x3B9ACA00',
      number: '0x1',
      hash: '0x' + 'cc'.repeat(32),
      timestamp: '0x60000000',
      gasLimit: '0x1C9C380',
      gasUsed: '0x5208',
    }),
    ...overrides,
  });
}

describe('transferEth', () => {
  // ── Input validation: address ──────────────────────────────────────

  describe('address validation', () => {
    it('should throw TRANSFER_INVALID_ADDRESS for non-0x string', async () => {
      const client = createSuccessClient();
      await expect(
        transferEth(client, { to: 'not-an-address' as `0x${string}`, amount: 1n }),
      ).rejects.toThrow(GIWAError);

      try {
        await transferEth(client, { to: 'not-an-address' as `0x${string}`, amount: 1n });
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_ADDRESS);
      }
    });

    it('should throw TRANSFER_INVALID_ADDRESS for malformed hex', async () => {
      const client = createSuccessClient();
      await expect(
        transferEth(client, { to: '0xINVALID' as `0x${string}`, amount: 1n }),
      ).rejects.toThrow(GIWAError);

      try {
        await transferEth(client, { to: '0xINVALID' as `0x${string}`, amount: 1n });
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_ADDRESS);
      }
    });
  });

  // ── Input validation: amount ───────────────────────────────────────

  describe('amount validation', () => {
    it('should throw TRANSFER_INVALID_AMOUNT for zero bigint', async () => {
      const client = createSuccessClient();
      await expect(
        transferEth(client, { to: VALID_RECIPIENT, amount: 0n }),
      ).rejects.toThrow(GIWAError);

      try {
        await transferEth(client, { to: VALID_RECIPIENT, amount: 0n });
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_AMOUNT);
      }
    });

    it('should throw TRANSFER_INVALID_AMOUNT for negative bigint', async () => {
      const client = createSuccessClient();
      await expect(
        transferEth(client, { to: VALID_RECIPIENT, amount: -1n }),
      ).rejects.toThrow(GIWAError);

      try {
        await transferEth(client, { to: VALID_RECIPIENT, amount: -1n });
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_AMOUNT);
      }
    });

    it('should throw TRANSFER_INVALID_AMOUNT for empty string', async () => {
      const client = createSuccessClient();
      await expect(
        transferEth(client, { to: VALID_RECIPIENT, amount: '' }),
      ).rejects.toThrow(GIWAError);

      try {
        await transferEth(client, { to: VALID_RECIPIENT, amount: '' });
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_AMOUNT);
      }
    });

    it('should throw TRANSFER_INVALID_AMOUNT for non-numeric string', async () => {
      const client = createSuccessClient();
      await expect(
        transferEth(client, { to: VALID_RECIPIENT, amount: 'abc' }),
      ).rejects.toThrow(GIWAError);

      try {
        await transferEth(client, { to: VALID_RECIPIENT, amount: 'abc' });
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_AMOUNT);
      }
    });

    it('rejects more than 18 decimal places instead of rounding them away', async () => {
      const client = createSuccessClient();
      await expect(transferEth(client, { to: VALID_RECIPIENT, amount: '1.0000000000000000001' }))
        .rejects.toMatchObject({ code: GIWAErrorCode.TRANSFER_INVALID_AMOUNT, message: expect.stringContaining('would be rounded') });
    });

    it('should throw TRANSFER_INVALID_AMOUNT for string "0"', async () => {
      const client = createSuccessClient();
      await expect(
        transferEth(client, { to: VALID_RECIPIENT, amount: '0' }),
      ).rejects.toThrow(GIWAError);

      try {
        await transferEth(client, { to: VALID_RECIPIENT, amount: '0' });
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_AMOUNT);
      }
    });
  });

  // ── Amount parsing ─────────────────────────────────────────────────

  describe('amount parsing', () => {
    it('should parse string amount via parseEther', async () => {
      let capturedValue: bigint | undefined;
      const TX_HASH = '0x' + 'ab'.repeat(32);

      const client = createMockGIWAClient({
        eth_getTransactionCount: () => '0x0',
        eth_sendRawTransaction: (_rawTx: unknown) => {
          // We can't easily inspect the raw tx, but we verify the result
          return TX_HASH;
        },
        eth_getTransactionReceipt: () => ({
          transactionHash: TX_HASH,
          blockHash: '0x' + 'bb'.repeat(32),
          blockNumber: '0x1',
          contractAddress: null,
          cumulativeGasUsed: '0x5208',
          effectiveGasPrice: '0x3B9ACA00',
          from: SENDER_ADDRESS.toLowerCase(),
          gasUsed: '0x5208',
          logs: [],
          logsBloom: '0x' + '00'.repeat(256),
          status: '0x1',
          to: VALID_RECIPIENT.toLowerCase(),
          transactionIndex: '0x0',
          type: '0x2',
        }),
        eth_chainId: () => '0x164AE',
        eth_maxPriorityFeePerGas: () => '0x1',
        eth_estimateGas: () => '0x5208',
        eth_getBlockByNumber: () => ({
          baseFeePerGas: '0x3B9ACA00',
          number: '0x1',
          hash: '0x' + 'cc'.repeat(32),
          timestamp: '0x60000000',
          gasLimit: '0x1C9C380',
          gasUsed: '0x5208',
        }),
      });

      const result = await transferEth(client, { to: VALID_RECIPIENT, amount: '1.5' });

      // If we get a result, the string was parsed and transaction succeeded
      expect(result.hash).toBe(TX_HASH);
      expect(result.receipt).toBeDefined();
    });

    it('should accept bigint amount directly', async () => {
      const client = createSuccessClient();
      const result = await transferEth(client, {
        to: VALID_RECIPIENT,
        amount: 1000000000000000000n,
      });

      expect(result.hash).toBeDefined();
      expect(result.receipt).toBeDefined();
    });
  });

  // ── Success path ───────────────────────────────────────────────────

  describe('success path', () => {
    it('should return TransferResult with hash, receipt, from, to', async () => {
      const client = createSuccessClient();
      const result = await transferEth(client, { to: VALID_RECIPIENT, amount: 1n });

      expect(result.hash).toBeDefined();
      expect(typeof result.hash).toBe('string');
      expect(result.hash.startsWith('0x')).toBe(true);

      expect(result.receipt).toBeDefined();
      expect(result.receipt.status).toBe('success');

      expect(result.from).toBe(getAddress(SENDER_ADDRESS));
      expect(result.to).toBe(getAddress(VALID_RECIPIENT));
    });

    it('returns the hash of the transaction that ran after a speed-up', async () => {
      // The sent hash has no receipt once replaced; reporting it would send a
      // `tx get` to TX_NOT_FOUND although the transfer succeeded.
      const SPED_UP = ('0x' + 'ee'.repeat(32)) as Hash;
      const client = createSuccessClient();
      spyOnReceiptWaiter(client.publicClient).mockImplementation(async (args) => {
        const replacement = { transactionHash: SPED_UP, status: 'success', blockHash: '0x' + 'bb'.repeat(32), blockNumber: 1n } as TransactionReceipt;
        (args as { onReplaced?: (info: unknown) => void }).onReplaced?.({
          reason: 'repriced', transaction: { hash: SPED_UP }, transactionReceipt: replacement,
        });
        return replacement;
      });

      const result = await transferEth(client, { to: VALID_RECIPIENT, amount: 1n });
      expect(result.hash).toBe(SPED_UP);
    });
  });

  // ── Failure paths ──────────────────────────────────────────────────

  describe('failure paths', () => {
    it('should throw TRANSFER_FAILED when receipt status is reverted', async () => {
      const TX_HASH = '0x' + 'ab'.repeat(32);
      const client = createSuccessClient({
        eth_getTransactionReceipt: () => ({
          transactionHash: TX_HASH,
          blockHash: '0x' + 'bb'.repeat(32),
          blockNumber: '0x1',
          contractAddress: null,
          cumulativeGasUsed: '0x5208',
          effectiveGasPrice: '0x3B9ACA00',
          from: SENDER_ADDRESS.toLowerCase(),
          gasUsed: '0x5208',
          logs: [],
          logsBloom: '0x' + '00'.repeat(256),
          status: '0x0', // reverted
          to: VALID_RECIPIENT.toLowerCase(),
          transactionIndex: '0x0',
          type: '0x2',
        }),
        // The revert is confirmed against the sealed block before it is reported.
        eth_getBlockByHash: () => mockBlockResponse(),
      });

      try {
        await transferEth(client, { to: VALID_RECIPIENT, amount: 1n });
        // Should not reach here
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_FAILED);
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
        await transferEth(client, { to: VALID_RECIPIENT, amount: 1n });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_FAILED);
        expect((error as GIWAError).cause).toBeDefined();
      }
    });

    it('should re-throw GIWAError without wrapping', async () => {
      // Validation errors (GIWAError) should pass through without double-wrapping
      const client = createSuccessClient();

      try {
        await transferEth(client, { to: 'bad-addr' as `0x${string}`, amount: 1n });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        // It should be the original validation error, not wrapped in TRANSFER_FAILED
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_ADDRESS);
      }
    });

    it('should handle non-Error thrown values without cause', async () => {
      // Directly mock walletClient.sendTransaction to throw a non-Error value,
      // bypassing viem's internal error wrapping.
      const client = createSuccessClient();
      client.walletClient!.sendTransaction = () => {
        throw 'string-error';
      };

      try {
        await transferEth(client, { to: VALID_RECIPIENT, amount: 1n });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_FAILED);
        expect((error as GIWAError).cause).toBeUndefined();
      }
    });
  });

  // ── SmartAccount path ─────────────────────────────────────────────

  describe('SmartAccount path', () => {
    it('is TX_NOT_CONFIRMED with the UserOperation hash when its receipt cannot be read', async () => {
      // Submitted already: the operation can still be included, so this must not
      // read as a failure that a retry would fix.
      const client = createMockSmartGIWAClient({
        waitForUserOperationReceipt: async () => { throw new Error('Timed out while waiting for User Operation'); },
      });
      const error = await transferEth(client, { to: VALID_RECIPIENT, amount: 1n }).catch((e) => e);
      expect(error).toBeInstanceOf(GIWAError);
      expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
      expect(error.details.userOpHash).toMatch(/^0x[0-9a-f]{64}$/);
      expect(error.message).toContain(error.details.userOpHash);
    });

    it('fails when the UserOperation reverted, even though its bundle transaction succeeded', async () => {
      // success: false with receipt.status: 'success' — nothing was transferred.
      const base = createMockSmartGIWAClient();
      const { receipt } = await (base.bundlerClient as unknown as {
        waitForUserOperationReceipt: () => Promise<{ receipt: TransactionReceipt }>;
      }).waitForUserOperationReceipt();
      const USER_OP = '0x' + '44'.repeat(32);
      const client = createMockSmartGIWAClient({
        sendUserOperation: async () => USER_OP as Hash,
        waitForUserOperationReceipt: async () => ({ receipt, success: false, userOpHash: USER_OP }),
      }, {
        // The chain's sealed copy of the bundle confirms the failure.
        eth_getTransactionReceipt: () => mockBundleReceipt({ userOpHash: USER_OP as Hash, success: false, transactionHash: receipt.transactionHash }),
      });
      const error = await transferEth(client, { to: VALID_RECIPIENT, amount: 1n }).catch((e) => e);
      expect(error.code).toBe(GIWAErrorCode.TRANSFER_FAILED);
      // The bundle hash alone would show success on `tx get`; name the operation too.
      expect(error.details).toEqual({ hash: receipt.transactionHash, userOpHash: USER_OP });
      expect(error.message).toMatch(new RegExp(`^ETH transfer failed: UserOperation ${USER_OP} reverted inside bundle transaction`));
    });

    it('is TX_NOT_CONFIRMED when the bundler answers with another operation\'s receipt', async () => {
      const base = createMockSmartGIWAClient();
      const { receipt } = await (base.bundlerClient as unknown as {
        waitForUserOperationReceipt: () => Promise<{ receipt: TransactionReceipt }>;
      }).waitForUserOperationReceipt();
      const client = createMockSmartGIWAClient({
        waitForUserOperationReceipt: async () => ({ receipt, success: true, userOpHash: '0x' + '55'.repeat(32) }),
      });
      await expect(transferEth(client, { to: VALID_RECIPIENT, amount: 1n })).rejects.toMatchObject({
        code: GIWAErrorCode.TX_NOT_CONFIRMED,
        message: expect.stringContaining('different UserOperation'),
      });
    });

    it('is TX_NOT_CONFIRMED with the userOpHash when the bundler answer has no receipt', async () => {
      const client = createMockSmartGIWAClient({
        waitForUserOperationReceipt: async () => ({ success: true }),
      });
      await expect(transferEth(client, { to: VALID_RECIPIENT, amount: 1n })).rejects.toMatchObject({
        code: GIWAErrorCode.TX_NOT_CONFIRMED,
        details: { userOpHash: expect.stringMatching(/^0x/) },
      });
    });

    it('keeps a non-Error bundler failure out of the cause', async () => {
      const client = createMockSmartGIWAClient({
        waitForUserOperationReceipt: async () => { throw 'bundler unreachable'; },
      });
      const error = await transferEth(client, { to: VALID_RECIPIENT, amount: 1n }).catch((e) => e);
      expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
      expect(error.cause).toBeUndefined();
    });


    it('should transfer ETH via bundlerClient sendUserOperation', async () => {
      const TX_HASH = ('0x' + 'ee'.repeat(32)) as Hash;
      const client = createMockSmartGIWAClient();

      const result = await transferEth(client, { to: VALID_RECIPIENT, amount: '1.0' });

      expect(result.hash).toBe(TX_HASH);
      // The operation's own key: the bundle transaction can carry other operations.
      expect(result.userOpHash).toBe('0x' + 'dd'.repeat(32));
      expect(result.receipt).toBeDefined();
      expect(result.to).toBe(getAddress(VALID_RECIPIENT));
    });

    it('should throw TRANSFER_FAILED when UserOperation receipt is reverted', async () => {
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
        await transferEth(client, { to: VALID_RECIPIENT, amount: 1n });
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
        await transferEth(client, { to: VALID_RECIPIENT, amount: 1n });
        expect.fail('Expected GIWAError to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_FAILED);
        expect((error as GIWAError).cause).toBeDefined();
      }
    });
  });
});
