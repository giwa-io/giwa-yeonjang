import { vi } from 'vitest';
import type { Address, Hash, Hex, JsonRpcAccount, PublicClient, TransactionReceipt } from 'viem';
import {
  createPublicClient,
  createWalletClient,
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  parseAbi,
} from 'viem';
import { giwaSepolia } from 'viem/chains';
import { publicActionsL2 } from 'viem/op-stack';
import type { BundlerClient, SmartAccount } from 'viem/account-abstraction';

import { createLocalAccount } from '@giwa-io/core';
import type { GIWAClient, GIWAReadClient } from '@giwa-io/core';

/** Well-known Hardhat account #0 private key (NOT a real secret). */
const HARDHAT_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

/**
 * RPC handler map: method name to handler function.
 * Handlers receive the RPC params spread as arguments and return the result.
 */
export type RpcHandlers = Record<string, (...args: unknown[]) => unknown>;

/**
 * Create a viem `custom()` transport backed by an in-memory handler map.
 *
 * Any RPC method not present in `handlers` will throw an error, making
 * unexpected calls immediately visible in tests.
 *
 * @example
 * ```ts
 * const transport = createMockTransport({
 *   eth_getBalance: () => '0xDE0B6B3A7640000', // 1 ETH
 * });
 * ```
 */
export function createMockTransport(handlers: RpcHandlers = {}) {
  return custom({
    request: async ({ method, params }: { method: string; params?: unknown[] }) => {
      const handler = handlers[method];
      if (handler) return handler(...(params ?? []));
      throw new Error(`Unhandled RPC method: ${method}`);
    },
  });
}

/**
 * Create a fully assembled mock `GIWAClient` for unit tests.
 *
 * Uses Hardhat account #0, giwaSepolia chain, and the mock transport.
 * The publicClient is extended with `publicActionsL2()` to match the
 * real `createGIWAClient` behaviour.
 *
 * @example
 * ```ts
 * const client = createMockGIWAClient({
 *   eth_sendRawTransaction: () => '0xabc...',
 *   eth_getTransactionReceipt: () => ({ status: '0x1', ... }),
 * });
 * const result = await transferEth(client, { to: '0x...', amount: 1n });
 * ```
 */
export function createMockGIWAClient(handlers: RpcHandlers = {}): GIWAClient {
  const transport = createMockTransport(handlers);
  const account = createLocalAccount({ privateKey: HARDHAT_PRIVATE_KEY });

  const publicClient = createPublicClient({
    chain: giwaSepolia,
    transport,
  }).extend(publicActionsL2());

  const walletClient = createWalletClient({
    account,
    chain: giwaSepolia,
    transport,
  });

  return {
    publicClient,
    walletClient,
    account,
    chain: giwaSepolia,
    address: account.address,
  };
}

/** Default mock tx hash returned by the browser-wallet mock's eth_sendTransaction. */
const MOCK_BROWSER_TX_HASH = ('0x' + 'cc'.repeat(32)) as Hash;

/**
 * Create a fully assembled mock `GIWAClient` that signs via a browser wallet
 * (EIP-1193 / `json-rpc` account) instead of a local private key.
 *
 * Mirrors {@link createMockGIWAClient}, but:
 * - the account is `{ address, type: 'json-rpc' }` (no signing key — viem routes
 *   writes to `eth_sendTransaction` so the "wallet" signs), and
 * - the default handlers cover `eth_sendTransaction` (returns a fake tx hash) and
 *   `eth_getTransactionReceipt` (returns a success receipt) so that
 *   `waitForTransactionReceipt` resolves.
 *
 * The address is derived from the Hardhat key to guarantee a valid checksum
 * address without holding the key on the account (a real browser wallet never
 * exposes its key to the dapp).
 *
 * @example
 * ```ts
 * const client = createMockBrowserGIWAClient({
 *   eth_sendTransaction: (tx) => { recorded.push('eth_sendTransaction'); return '0xabc...'; },
 * });
 * await transferEth(client, { to: '0x...', amount: 1n });
 * ```
 */
export function createMockBrowserGIWAClient(handlers: RpcHandlers = {}): GIWAClient {
  // Derive a valid checksum address from the Hardhat key, then drop the key:
  // a json-rpc account carries only an address (the wallet keeps the key).
  const { address } = createLocalAccount({ privateKey: HARDHAT_PRIVATE_KEY });
  const account = { address, type: 'json-rpc' } as unknown as JsonRpcAccount;

  const defaultReceipt = {
    transactionHash: MOCK_BROWSER_TX_HASH,
    blockHash: '0x' + 'bb'.repeat(32),
    blockNumber: '0x1',
    contractAddress: null,
    cumulativeGasUsed: '0x5208',
    effectiveGasPrice: '0x3B9ACA00',
    from: address.toLowerCase(),
    gasUsed: '0x5208',
    logs: [],
    logsBloom: '0x' + '00'.repeat(256),
    status: '0x1',
    to: '0x0000000000000000000000000000000000000000',
    transactionIndex: '0x0',
    type: '0x2',
  };

  const transport = createMockTransport({
    eth_chainId: () => '0x' + giwaSepolia.id.toString(16),
    eth_sendTransaction: () => MOCK_BROWSER_TX_HASH,
    eth_getTransactionReceipt: () => defaultReceipt,
    ...handlers,
  });

  const publicClient = createPublicClient({
    chain: giwaSepolia,
    transport,
  }).extend(publicActionsL2());

  const walletClient = createWalletClient({
    account,
    chain: giwaSepolia,
    transport,
  });

  return {
    publicClient,
    walletClient,
    account,
    chain: giwaSepolia,
    address: account.address,
  };
}

/** Default mock smart account address. */
const MOCK_SMART_ACCOUNT_ADDRESS = '0x1234567890abcdef1234567890abcdef12345678' as Address;

/** Default mock tx hash for bundler responses. */
const MOCK_USER_OP_HASH = ('0x' + 'dd'.repeat(32)) as Hash;
const MOCK_TX_HASH = ('0x' + 'ee'.repeat(32)) as Hash;

export interface MockBundlerOverrides {
  sendUserOperation?: (...args: unknown[]) => Promise<Hash>;
  waitForUserOperationReceipt?: (...args: unknown[]) => Promise<{
    receipt: { transactionHash: Hash; status: 'success' | 'reverted'; [k: string]: unknown };
    [k: string]: unknown;
  }>;
}

/**
 * Create a mock `GIWAClient` with a SmartAccount (bundlerClient path).
 *
 * Uses a fake SmartAccount and mocked bundlerClient for testing transfer
 * functions through the SmartAccount code path.
 */
export function createMockSmartGIWAClient(
  overrides: MockBundlerOverrides = {},
  rpcHandlers: RpcHandlers = {},
): GIWAClient {
  // The chain RPC holds the sealed bundle for the default UserOperation with a
  // failed UserOperationEvent, so a failure the bundler reports is confirmed;
  // pass eth_getTransactionReceipt / eth_getBlockByHash to model other states.
  const transport = createMockTransport({
    eth_getBlockByHash: () => mockBlockResponse(),
    eth_getTransactionReceipt: () => mockBundleReceipt({ success: false }),
    ...rpcHandlers,
  });

  const publicClient = createPublicClient({
    chain: giwaSepolia,
    transport,
  }).extend(publicActionsL2());

  const mockAccount = {
    type: 'smart',
    address: MOCK_SMART_ACCOUNT_ADDRESS,
  } as unknown as SmartAccount;

  const defaultReceipt = {
    transactionHash: MOCK_TX_HASH,
    blockHash: '0x' + 'bb'.repeat(32),
    blockNumber: 1n,
    contractAddress: null,
    cumulativeGasUsed: 21000n,
    effectiveGasPrice: 1000000000n,
    from: MOCK_SMART_ACCOUNT_ADDRESS.toLowerCase(),
    gasUsed: 21000n,
    logs: [],
    logsBloom: '0x' + '00'.repeat(256),
    status: 'success' as const,
    to: '0x0000000000000000000000000000000000000000',
    transactionIndex: 0,
    type: '0x2',
  };

  const bundlerClient = {
    sendUserOperation: overrides.sendUserOperation ?? (async () => MOCK_USER_OP_HASH),
    waitForUserOperationReceipt: overrides.waitForUserOperationReceipt ?? (async () => ({
      receipt: defaultReceipt,
      userOpHash: MOCK_USER_OP_HASH,
      success: true,
    })),
  } as unknown as BundlerClient;

  return {
    publicClient,
    bundlerClient,
    account: mockAccount,
    chain: giwaSepolia,
    address: MOCK_SMART_ACCOUNT_ADDRESS,
  };
}

/**
 * Create a minimal read-only mock client for balance/token tests.
 */
export function createMockReadClient(handlers: RpcHandlers = {}): GIWAReadClient {
  const transport = createMockTransport(handlers);
  const publicClient = createPublicClient({
    chain: giwaSepolia,
    transport,
  }).extend(publicActionsL2());

  return {
    publicClient,
    chain: giwaSepolia,
  };
}

/**
 * RPC-encoded block for `eth_getBlockByHash`, so a receipt pointing at `hash`
 * counts as sealed. Write actions confirm a reverted receipt against its sealed
 * block before reporting the failure.
 */
export function mockBlockResponse(hash = '0x' + 'bb'.repeat(32)) {
  return {
    hash, number: '0x1', timestamp: '0x60000000', parentHash: '0x' + '00'.repeat(32),
    nonce: '0x0000000000000000', sha3Uncles: '0x' + '00'.repeat(32), logsBloom: '0x' + '00'.repeat(256),
    transactionsRoot: '0x' + '00'.repeat(32), stateRoot: '0x' + '00'.repeat(32),
    receiptsRoot: '0x' + '00'.repeat(32), miner: '0x' + '11'.repeat(20), difficulty: '0x0',
    totalDifficulty: '0x0', extraData: '0x', size: '0x100', gasLimit: '0x1C9C380', gasUsed: '0x0',
    mixHash: '0x' + '00'.repeat(32), transactions: [], uncles: [], baseFeePerGas: '0x1',
  };
}

/** EntryPoint used by {@link mockBundleReceipt}. */
export const MOCK_ENTRY_POINT = '0x433709009B8330FDa32311DF1C2AFA402eD8D009';

/**
 * RPC-encoded receipt of a sealed bundle transaction to the EntryPoint, carrying
 * the `UserOperationEvent` for `userOpHash`. A reported UserOperation failure is
 * confirmed from this receipt (read from the chain RPC, not the bundler).
 */
export function mockBundleReceipt({
  userOpHash = MOCK_USER_OP_HASH,
  success,
  transactionHash = MOCK_TX_HASH,
  blockHash = '0x' + 'bb'.repeat(32),
}: { userOpHash?: Hash; success: boolean; transactionHash?: Hash; blockHash?: string }) {
  const event = parseAbi([
    'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
  ]);
  return {
    transactionHash, blockHash, blockNumber: '0x1', from: '0x' + '22'.repeat(20), to: MOCK_ENTRY_POINT,
    status: '0x1', gasUsed: '0x5208', cumulativeGasUsed: '0x5208', effectiveGasPrice: '0x1', contractAddress: null,
    logs: [{
      address: MOCK_ENTRY_POINT,
      topics: encodeEventTopics({
        abi: event,
        eventName: 'UserOperationEvent',
        args: { userOpHash, sender: MOCK_SMART_ACCOUNT_ADDRESS, paymaster: '0x0000000000000000000000000000000000000000' },
      }),
      data: encodeAbiParameters(
        [{ type: 'uint256' }, { type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }],
        [0n, success, 1n, 1n],
      ),
      blockHash, blockNumber: '0x1', logIndex: '0x0', transactionHash, transactionIndex: '0x0', removed: false,
    }],
    logsBloom: '0x' + '00'.repeat(256), transactionIndex: '0x0', type: '0x2',
  };
}

/**
 * Spy on viem's receipt waiter of `client`. The SDK calls it on a scope of the
 * client (`publicClient.scope({ signal })`, so that ending the wait cancels its
 * requests), which is a fresh object — the scope is pointed back at the client so
 * that the spy sees the call.
 */
export function spyOnReceiptWaiter<C extends PublicClient>(client: C) {
  // Once: the wait's own scope. Later scopes (the sealed-receipt lookups) stay real.
  vi.spyOn(client, 'scope').mockReturnValueOnce(client as never);
  return vi.spyOn(client, 'waitForTransactionReceipt');
}
