import { describe, it, expect } from 'vitest';
import type { Chain, JsonRpcAccount } from 'viem';
import { defineChain } from 'viem';

import {
  createLocalAccount,
  createGIWAClient,
  isEOAClient,
  GIWAError,
  GIWAErrorCode,
} from '@giwa-io/core';
import { giwaSepolia } from 'viem/chains';
import { chainConfig } from 'viem/op-stack';
import type { SmartAccount } from 'viem/account-abstraction';

import { createMockTransport } from './helpers/mock-transport';

// Well-known Hardhat account #0 (NOT a real secret)
const VALID_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

function createTestAccount() {
  return createLocalAccount({ privateKey: VALID_PRIVATE_KEY });
}

/** A json-rpc (browser-wallet) account: address only, no signing key. */
function createJsonRpcAccount(): JsonRpcAccount {
  const { address } = createTestAccount();
  return { address, type: 'json-rpc' } as unknown as JsonRpcAccount;
}

describe('createGIWAClient', () => {
  it('should create a client with default chain (giwaSepolia)', () => {
    const account = createTestAccount();
    const client = createGIWAClient({ account });

    expect(client.account).toBe(account);
    expect(client.address).toBe(account.address);
    expect(client.chain.id).toBe(giwaSepolia.id);
    expect(client.chain.name).toBe('GIWA Sepolia');
    expect(client.publicClient).toBeDefined();
    expect(client.walletClient).toBeDefined();
  });

  it('should expose publicClient with the correct chain', () => {
    const account = createTestAccount();
    const client = createGIWAClient({ account });

    expect(client.publicClient.chain).toBeDefined();
    expect(client.publicClient.chain?.id).toBe(giwaSepolia.id);
  });

  it('should expose walletClient with the correct account', () => {
    const account = createTestAccount();
    const client = createGIWAClient({ account });

    expect(client.walletClient).toBeDefined();
    expect(client.walletClient!.account).toBeDefined();
    expect(client.walletClient!.account?.address).toBe(account.address);
  });

  it('should accept a custom chain', () => {
    const account = createTestAccount();
    const customChain = { ...giwaSepolia, id: 99999, name: 'Custom' };
    const client = createGIWAClient({ account, chain: customChain });

    expect(client.chain.id).toBe(99999);
    expect(client.chain.name).toBe('Custom');
  });

  it('should accept a custom rpcUrl', () => {
    const account = createTestAccount();
    const client = createGIWAClient({
      account,
      rpcUrl: 'https://custom-rpc.example.com',
    });

    // Client should be created successfully with the custom URL
    expect(client.publicClient).toBeDefined();
    expect(client.walletClient).toBeDefined();
  });

  it('should throw GIWAError when account is missing', () => {
    expect(() =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      createGIWAClient({ account: undefined as any }),
    ).toThrow(GIWAError);

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      createGIWAClient({ account: undefined as any });
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.CLIENT_MISSING_ACCOUNT);
    }
  });

  it('should extend publicClient with publicActionsL2 methods', () => {
    const account = createTestAccount();
    const client = createGIWAClient({ account });

    // publicActionsL2 adds L2-specific estimation methods at runtime.
    // The interface keeps PublicClient for API stability, but the extended
    // methods are available on the actual object.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pc = client.publicClient as any;
    expect(typeof pc.estimateL1Fee).toBe('function');
    expect(typeof pc.estimateL1Gas).toBe('function');
    expect(typeof pc.estimateTotalFee).toBe('function');
    expect(typeof pc.estimateTotalGas).toBe('function');
  });

  it('should accept any viem Chain (chain-agnostic for future mainnet)', () => {
    const account = createTestAccount();

    // Define a completely custom OP Stack chain to verify chain-agnosticity
    const customOpChain: Chain = defineChain({
      ...chainConfig,
      id: 777777,
      name: 'Custom OP Chain',
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: {
        default: { http: ['https://rpc.custom-op.example.com'] },
      },
    });

    const client = createGIWAClient({ account, chain: customOpChain });

    expect(client.chain.id).toBe(777777);
    expect(client.chain.name).toBe('Custom OP Chain');
    expect(client.publicClient).toBeDefined();
    expect(client.walletClient).toBeDefined();
  });

  it('should create a bundlerClient when account is a SmartAccount', () => {
    const mockSmartAccount = {
      type: 'smart',
      address: '0x1234567890abcdef1234567890abcdef12345678',
    } as unknown as SmartAccount;

    const client = createGIWAClient({
      account: mockSmartAccount,
      bundlerUrl: 'https://bundler.example.com',
    });

    expect(client.bundlerClient).toBeDefined();
    expect(client.walletClient).toBeUndefined();
    expect(client.address).toBe('0x1234567890abcdef1234567890abcdef12345678');
  });

  it('should throw AA_BUNDLER_CLIENT_FAILED when SmartAccount but no bundlerUrl', () => {
    const mockSmartAccount = {
      type: 'smart',
      address: '0x1234567890abcdef1234567890abcdef12345678',
    } as unknown as SmartAccount;

    try {
      createGIWAClient({ account: mockSmartAccount });
      expect.fail('Expected GIWAError to be thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_BUNDLER_CLIENT_FAILED);
    }
  });
});

describe('createGIWAClient — browser wallet (json-rpc)', () => {
  it('(a) builds a walletClient (no bundler) for a json-rpc account + custom transport', () => {
    const account = createJsonRpcAccount();
    const client = createGIWAClient({
      account,
      transport: createMockTransport(),
      chain: giwaSepolia,
    });

    expect(client.walletClient).toBeDefined();
    expect(client.bundlerClient).toBeUndefined();
    expect(client.address).toBe(account.address);
    expect(client.account.type).toBe('json-rpc');
  });

  it('(b) the walletClient uses the PASSED transport, not an internal http one', async () => {
    // The mock transport throws on any unhandled method. We register ONLY
    // eth_sendTransaction; if the client built its own http transport instead
    // of using ours, this handler would never be hit (and a real network call
    // would be attempted). Observing the handler proves the passed transport is used.
    const TX_HASH = '0x' + 'cc'.repeat(32);
    let observedMethod: string | undefined;

    const account = createJsonRpcAccount();
    const client = createGIWAClient({
      account,
      transport: createMockTransport({
        // json-rpc sendTransaction does a chain check first; registering ONLY
        // these two proves our transport is used — an internal http transport
        // would never reach these handlers (it would hit the network instead).
        eth_chainId: () => '0x' + giwaSepolia.id.toString(16),
        eth_sendTransaction: () => {
          observedMethod = 'eth_sendTransaction';
          return TX_HASH;
        },
      }),
      chain: giwaSepolia,
    });

    const hash = await client.walletClient!.sendTransaction({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      account: account as any,
      to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      value: 0n,
      chain: giwaSepolia,
    });

    expect(hash).toBe(TX_HASH);
    expect(observedMethod).toBe('eth_sendTransaction');
  });

  it('(d) back-compat: EOA account with NO transport still builds a working walletClient', () => {
    const account = createTestAccount();
    const client = createGIWAClient({ account });

    expect(client.walletClient).toBeDefined();
    expect(client.bundlerClient).toBeUndefined();
    expect(client.address).toBe(account.address);
  });

  it('(e) throws CLIENT_MISSING_TRANSPORT for a json-rpc account without a custom transport', () => {
    const account = createJsonRpcAccount();

    try {
      createGIWAClient({ account });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.CLIENT_MISSING_TRANSPORT);
    }
  });
});

describe('isEOAClient', () => {
  it('should return true for EOA client', () => {
    const account = createTestAccount();
    const client = createGIWAClient({ account });

    expect(isEOAClient(client)).toBe(true);
  });

  it('(c) should return true for a browser-wallet (json-rpc) client', () => {
    const account = createJsonRpcAccount();
    const client = createGIWAClient({
      account,
      transport: createMockTransport(),
      chain: giwaSepolia,
    });

    expect(isEOAClient(client)).toBe(true);
  });

  it('should return false for SmartAccount client', () => {
    const mockSmartAccount = {
      type: 'smart',
      address: '0x1234567890abcdef1234567890abcdef12345678',
    } as unknown as SmartAccount;

    const client = createGIWAClient({
      account: mockSmartAccount,
      bundlerUrl: 'https://bundler.example.com',
    });

    expect(isEOAClient(client)).toBe(false);
  });
});
