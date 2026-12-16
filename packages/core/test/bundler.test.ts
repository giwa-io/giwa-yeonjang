import { describe, it, expect, vi } from 'vitest';
import type { Address, Hex } from 'viem';
import { createClient, createPublicClient, encodeAbiParameters, encodeEventTopics, http, parseAbi } from 'viem';
import { giwaSepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';

import {
  createGIWABundlerClient,
  sendTransaction,
  toGIWASmartAccount,
  GIWAError,
  GIWAErrorCode,
} from '@giwa-io/core';

// Well-known Hardhat account #0 (NOT a real secret)
const VALID_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const FACTORY_ADDRESS = '0x1234567890abcdef1234567890abcdef12345678' as Address;
const SMART_ACCOUNT_ADDRESS = '0xaabbccddee1234567890abcdef1234567890abcd' as Address;
const BUNDLER_URL = 'https://bundler.example.com/rpc';

function createTestSigner() {
  return privateKeyToAccount(VALID_PRIVATE_KEY);
}

async function createTestSmartAccount() {
  const client = createPublicClient({
    chain: giwaSepolia,
    transport: http(),
  });
  const signer = createTestSigner();
  return toGIWASmartAccount({
    client,
    owners: [{ type: 'address', address: signer.address }],
    signer,
    factoryAddress: FACTORY_ADDRESS,
    address: SMART_ACCOUNT_ADDRESS,
  });
}

import { createMockTransport, mockBlockResponse, mockBundleReceipt } from './helpers/mock-transport';

const BLOCK_HASH = ('0x' + 'bb'.repeat(32)) as Hex;

describe('createGIWABundlerClient', () => {
  it('should throw GIWAError when account is missing', () => {
    expect(() =>
      createGIWABundlerClient({
        account: undefined as any,
        bundlerUrl: BUNDLER_URL,
      }),
    ).toThrow(GIWAError);

    try {
      createGIWABundlerClient({
        account: undefined as any,
        bundlerUrl: BUNDLER_URL,
      });
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_BUNDLER_CLIENT_FAILED);
    }
  });

  it('should throw GIWAError when bundlerUrl is missing', async () => {
    const smartAccount = await createTestSmartAccount();

    expect(() =>
      createGIWABundlerClient({
        account: smartAccount,
        bundlerUrl: '' as string,
      }),
    ).toThrow(GIWAError);

    try {
      createGIWABundlerClient({
        account: smartAccount,
        bundlerUrl: '' as string,
      });
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_BUNDLER_CLIENT_FAILED);
    }
  });

  it('should create a bundler client with valid params', async () => {
    const smartAccount = await createTestSmartAccount();

    const bundlerClient = createGIWABundlerClient({
      account: smartAccount,
      bundlerUrl: BUNDLER_URL,
    });

    expect(bundlerClient).toBeDefined();
    expect(bundlerClient.account).toBe(smartAccount);
    expect(bundlerClient.chain?.id).toBe(giwaSepolia.id);
  });

  it('should accept a custom chain', async () => {
    const smartAccount = await createTestSmartAccount();
    const customChain = { ...giwaSepolia, id: 99999, name: 'Custom' };

    const bundlerClient = createGIWABundlerClient({
      account: smartAccount,
      bundlerUrl: BUNDLER_URL,
      chain: customChain,
    });

    expect(bundlerClient.chain?.id).toBe(99999);
  });

  it('should accept paymaster configuration', async () => {
    const smartAccount = await createTestSmartAccount();

    const bundlerClient = createGIWABundlerClient({
      account: smartAccount,
      bundlerUrl: BUNDLER_URL,
      paymaster: true,
    });

    expect(bundlerClient).toBeDefined();
    expect(bundlerClient.paymaster).toBe(true);
  });
});

describe('sendTransaction', () => {
  it('should throw GIWAError when to address is missing', async () => {
    const smartAccount = await createTestSmartAccount();
    const bundlerClient = createGIWABundlerClient({
      account: smartAccount,
      bundlerUrl: BUNDLER_URL,
    });

    await expect(
      sendTransaction(bundlerClient as any, {
        to: '' as Address,
      }),
    ).rejects.toThrow(GIWAError);

    try {
      await sendTransaction(bundlerClient as any, {
        to: '' as Address,
      });
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_SEND_USER_OP_FAILED);
    }
  });

  it('should send a transaction and return the tx hash', async () => {
    const TX_HASH = '0x1111111111111111111111111111111111111111111111111111111111111111' as Hex;
    const USER_OP_HASH = '0x2222222222222222222222222222222222222222222222222222222222222222' as Hex;

    const mockBundlerClient = {
      sendUserOperation: vi.fn().mockResolvedValue(USER_OP_HASH),
      waitForUserOperationReceipt: vi.fn().mockResolvedValue({
        receipt: { transactionHash: TX_HASH, blockHash: BLOCK_HASH, status: 'success' },
        success: true,
        userOpHash: USER_OP_HASH,
      }),
    };

    const result = await sendTransaction(mockBundlerClient as any, {
      to: '0x0000000000000000000000000000000000000001' as Address,
      value: 100n,
      data: '0xdeadbeef' as Hex,
    });

    expect(result).toBe(TX_HASH);
    expect(mockBundlerClient.sendUserOperation).toHaveBeenCalledWith({
      calls: [{ to: '0x0000000000000000000000000000000000000001', value: 100n, data: '0xdeadbeef' }],
    });
    expect(mockBundlerClient.waitForUserOperationReceipt).toHaveBeenCalledWith({
      hash: USER_OP_HASH,
    });
  });

  it('should use default value and data when omitted', async () => {
    const TX_HASH = '0x1111111111111111111111111111111111111111111111111111111111111111' as Hex;
    const USER_OP_HASH = '0x2222222222222222222222222222222222222222222222222222222222222222' as Hex;

    const mockBundlerClient = {
      sendUserOperation: vi.fn().mockResolvedValue(USER_OP_HASH),
      waitForUserOperationReceipt: vi.fn().mockResolvedValue({
        receipt: { transactionHash: TX_HASH, blockHash: BLOCK_HASH, status: 'success' },
        success: true,
        userOpHash: USER_OP_HASH,
      }),
    };

    const result = await sendTransaction(mockBundlerClient as any, {
      to: '0x0000000000000000000000000000000000000001' as Address,
    });

    expect(result).toBe(TX_HASH);
    expect(mockBundlerClient.sendUserOperation).toHaveBeenCalledWith({
      calls: [{ to: '0x0000000000000000000000000000000000000001', value: 0n, data: '0x' }],
    });
  });

  describe('after the UserOperation is submitted', () => {
    const TX_HASH = '0x1111111111111111111111111111111111111111111111111111111111111111' as Hex;
    const USER_OP_HASH = '0x2222222222222222222222222222222222222222222222222222222222222222' as Hex;
    // The RPC client the bundler client was created with; its bundle block is sealed.
    const sealedChain = () => createPublicClient({
      chain: giwaSepolia,
      transport: createMockTransport({
        eth_getBlockByHash: () => mockBlockResponse(BLOCK_HASH),
        // The chain's copy of the bundle: the operation failed.
        eth_getTransactionReceipt: () => mockBundleReceipt({ userOpHash: USER_OP_HASH, success: false, transactionHash: TX_HASH, blockHash: BLOCK_HASH }),
      }),
    });
    const send = (wait: () => Promise<unknown>, client: unknown = sealedChain()) => sendTransaction({
      sendUserOperation: vi.fn().mockResolvedValue(USER_OP_HASH),
      waitForUserOperationReceipt: vi.fn(wait),
      client,
    } as any, { to: '0x0000000000000000000000000000000000000001' as Address });

    it('fails with the userOpHash when the operation itself reverted inside a successful bundle', async () => {
      const error = await send(async () => ({
        receipt: { transactionHash: TX_HASH, blockHash: BLOCK_HASH, status: 'success' },
        success: false,
        userOpHash: USER_OP_HASH,
      })).catch((e) => e);
      expect(error.code).toBe(GIWAErrorCode.AA_SEND_USER_OP_FAILED);
      expect(error.details).toMatchObject({ userOpHash: USER_OP_HASH, hash: TX_HASH });
    });

    it('is TX_NOT_CONFIRMED without a lookup hash when the submission returned no valid hash', async () => {
      const wait = vi.fn();
      const error = await sendTransaction({
        sendUserOperation: vi.fn().mockResolvedValue(null),
        waitForUserOperationReceipt: wait,
      } as any, { to: '0x0000000000000000000000000000000000000001' as Address }).catch((e) => e);
      expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
      expect(error.details?.userOpHash).toBeUndefined();
      expect(wait).not.toHaveBeenCalled();
    });

    it.each([
      ["the smart account's client (no bundler client)", 'account'],
      ['a plain viem Client', 'base'],
    ])('confirms a failure with %s, as viem picks the execution client', async (_label, kind) => {
      const transport = createMockTransport({
        eth_getBlockByHash: () => mockBlockResponse(BLOCK_HASH),
        eth_getTransactionReceipt: () => mockBundleReceipt({ userOpHash: USER_OP_HASH, success: false, transactionHash: TX_HASH, blockHash: BLOCK_HASH }),
      });
      const client = kind === 'base'
        ? createClient({ chain: giwaSepolia, transport })
        : createPublicClient({ chain: giwaSepolia, transport });
      const bundler = {
        sendUserOperation: vi.fn().mockResolvedValue(USER_OP_HASH),
        waitForUserOperationReceipt: vi.fn(async () => ({
          receipt: { transactionHash: TX_HASH, blockHash: BLOCK_HASH, status: 'success' },
          success: false,
          userOpHash: USER_OP_HASH,
        })),
        ...(kind === 'base' ? { client } : { account: { client } }),
      };
      const error = await sendTransaction(bundler as any, { to: '0x0000000000000000000000000000000000000001' as Address })
        .catch((e) => e);
      // Confirmed as a failure — not TX_NOT_CONFIRMED for lack of a usable client.
      expect(error.code).toBe(GIWAErrorCode.AA_SEND_USER_OP_FAILED);
    });

    it('is TX_NOT_CONFIRMED for a failure when there is no RPC client to confirm it', async () => {
      const error = await send(async () => ({
        receipt: { transactionHash: TX_HASH, blockHash: BLOCK_HASH, status: 'success' },
        success: false,
        userOpHash: USER_OP_HASH,
      }), null).catch((e) => e);
      expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
      expect(error.details).toMatchObject({ userOpHash: USER_OP_HASH });
    });

    it('does not report a failure from a preconfirmed bundle that sealed as a success', async () => {
      // The bundler answered from a preconfirmation (unknown block hash); the sealed
      // bundle's EntryPoint event says the operation succeeded.
      const PRE = ('0x' + 'cd'.repeat(32)) as Hex;
      const ENTRY_POINT = '0x433709009B8330FDa32311DF1C2AFA402eD8D009';
      const event = parseAbi(['event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)']);
      const log = {
        address: ENTRY_POINT,
        topics: encodeEventTopics({ abi: event, eventName: 'UserOperationEvent', args: { userOpHash: USER_OP_HASH, sender: ENTRY_POINT, paymaster: ENTRY_POINT } }),
        data: encodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }], [0n, true, 1n, 1n]),
        blockHash: BLOCK_HASH, blockNumber: '0x1', logIndex: '0x0', transactionHash: TX_HASH, transactionIndex: '0x0', removed: false,
      };
      const client = createPublicClient({
        chain: giwaSepolia,
        transport: createMockTransport({
          eth_getBlockByHash: (hash) => (hash === BLOCK_HASH ? mockBlockResponse(BLOCK_HASH) : null),
          eth_getTransactionReceipt: () => ({
            transactionHash: TX_HASH, blockHash: BLOCK_HASH, blockNumber: '0x1', from: ENTRY_POINT, to: ENTRY_POINT,
            status: '0x1', gasUsed: '0x1', cumulativeGasUsed: '0x1', effectiveGasPrice: '0x1', contractAddress: null,
            logs: [log], logsBloom: '0x' + '00'.repeat(256), transactionIndex: '0x0', type: '0x2',
          }),
        }),
      });
      const result = await send(async () => ({
        receipt: { transactionHash: TX_HASH, blockHash: PRE, status: 'success', to: ENTRY_POINT, logs: [] },
        success: false,
        userOpHash: USER_OP_HASH,
      }), client);
      expect(result).toBe(TX_HASH);
    });

    it('is TX_NOT_CONFIRMED with the userOpHash when the receipt wait fails', async () => {
      await expect(send(async () => { throw new Error('timed out'); })).rejects.toMatchObject({
        code: GIWAErrorCode.TX_NOT_CONFIRMED,
        details: { userOpHash: USER_OP_HASH },
      });
    });

    it.each([
      ['no receipt', { success: true, userOpHash: USER_OP_HASH }],
      ['no success flag', { receipt: { transactionHash: TX_HASH }, userOpHash: USER_OP_HASH }],
      ['nothing', null],
      ['no userOpHash', { receipt: { transactionHash: TX_HASH, blockHash: BLOCK_HASH, status: 'success' }, success: true }],
      ['another operation\'s userOpHash', { receipt: { transactionHash: TX_HASH, blockHash: BLOCK_HASH, status: 'success' }, success: true, userOpHash: '0x' + '33'.repeat(32) }],
      ['no block hash', { receipt: { transactionHash: TX_HASH, status: 'success' }, success: true, userOpHash: USER_OP_HASH }],
      ['success for a reverted bundle', { receipt: { transactionHash: TX_HASH, blockHash: BLOCK_HASH, status: 'reverted' }, success: true, userOpHash: USER_OP_HASH }],
    ])('is TX_NOT_CONFIRMED when the bundler answer has %s', async (_label, answer) => {
      await expect(send(async () => answer)).rejects.toMatchObject({
        code: GIWAErrorCode.TX_NOT_CONFIRMED,
        details: { userOpHash: USER_OP_HASH },
      });
    });
  });

  it('should wrap bundler errors in GIWAError', async () => {
    const mockBundlerClient = {
      sendUserOperation: vi.fn().mockRejectedValue(new Error('bundler down')),
    };

    try {
      await sendTransaction(mockBundlerClient as any, {
        to: '0x0000000000000000000000000000000000000001' as Address,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_SEND_USER_OP_FAILED);
      expect((error as GIWAError).cause).toBeInstanceOf(Error);
    }
  });

  it('should handle non-Error thrown values', async () => {
    const mockBundlerClient = {
      sendUserOperation: vi.fn().mockRejectedValue('string error'),
    };

    try {
      await sendTransaction(mockBundlerClient as any, {
        to: '0x0000000000000000000000000000000000000001' as Address,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });
});
