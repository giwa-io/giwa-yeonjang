import type {
  Address,
  Chain,
  Hex,
  JsonRpcAccount,
  LocalAccount,
  PublicClient,
  Transport,
  WalletClient,
} from 'viem';
import type {
  BundlerClient,
  SmartAccount,
  PaymasterActions,
} from 'viem/account-abstraction';

/**
 * Parameters for creating a GIWA client.
 *
 * Supports EOA (LocalAccount), browser wallet (JsonRpcAccount), and SmartAccount.
 * When using a SmartAccount, `bundlerUrl` is required.
 */
export interface CreateGIWAClientParams {
  /** Account used for signing transactions. */
  account: LocalAccount | JsonRpcAccount | SmartAccount;

  /**
   * Chain to connect to.
   * Defaults to GIWA Sepolia (`giwaSepolia` from viem/chains).
   */
  chain?: Chain;

  /**
   * Custom RPC URL. Overrides the default from the chain definition.
   */
  rpcUrl?: string;

  /**
   * Custom transport. Defaults to `http(rpcUrl)`. Pass `custom(window.ethereum)`
   * together with a `JsonRpcAccount` (`{ address, type: 'json-rpc' }`) to sign
   * via a browser wallet (EIP-1193) — the wallet, not this SDK, holds the key.
   */
  transport?: Transport;

  /**
   * Bundler RPC URL.
   * Required when `account` is a SmartAccount. Ignored for EOA (LocalAccount).
   */
  bundlerUrl?: string;

  /** Paymaster configuration. Only used with SmartAccount. */
  paymaster?:
    | true
    | {
        getPaymasterData?: PaymasterActions['getPaymasterData'];
        getPaymasterStubData?: PaymasterActions['getPaymasterStubData'];
      };

  /** Paymaster context to pass to paymaster calls. Only used with SmartAccount. */
  paymasterContext?: unknown;
}

/**
 * Unified client that exposes read and write capabilities.
 *
 * - EOA (LocalAccount) / browser wallet (JsonRpcAccount): `walletClient` is set,
 *   `bundlerClient` is undefined.
 * - SmartAccount: `bundlerClient` is set, `walletClient` is undefined.
 *
 * Use `isEOAClient()` to narrow the type when accessing `walletClient` directly.
 */
export interface GIWAClient {
  /** The underlying viem PublicClient for read operations. */
  publicClient: PublicClient;

  /** The underlying viem WalletClient for EOA write operations. Undefined for SmartAccount. */
  walletClient?: WalletClient;

  /** The underlying viem BundlerClient for SmartAccount operations. Undefined for EOA. */
  bundlerClient?: BundlerClient;

  /**
   * The account attached to this client.
   * A `json-rpc` account signs via a browser wallet (EIP-1193); a `local`
   * account signs with a private key; a `smart` account uses ERC-4337.
   */
  account: LocalAccount | JsonRpcAccount | SmartAccount;

  /** The chain this client is connected to. */
  chain: Chain;

  /** Convenience accessor for the account address. */
  address: Address;
}

/**
 * Minimal read-only client for queries that don't need a wallet.
 * GIWAClient satisfies this interface via structural typing.
 */
export interface GIWAReadClient {
  publicClient: PublicClient;
  chain: Chain;
}

/**
 * Type guard: true when the client uses a WalletClient — i.e. an EOA
 * (`LocalAccount`) or a browser wallet (`JsonRpcAccount`) — and false for a
 * SmartAccount (which uses a BundlerClient).
 */
export function isEOAClient(
  client: GIWAClient,
): client is GIWAClient & { walletClient: WalletClient } {
  return client.account.type !== 'smart';
}

/**
 * Parameters for creating a GIWA Bundler Client.
 */
export interface CreateGIWABundlerClientParams {
  /** ERC-4337 smart account. */
  account: SmartAccount;

  /**
   * Chain to connect to.
   * Defaults to GIWA Sepolia (`giwaSepolia` from viem/chains).
   */
  chain?: Chain;

  /** Bundler RPC URL (e.g. Pimlico, Alchemy, Stackup). */
  bundlerUrl: string;

  /**
   * Optional execution RPC URL for on-chain reads.
   * If not provided, uses the chain's default RPC.
   */
  rpcUrl?: string;

  /** Paymaster configuration. */
  paymaster?:
    | true
    | {
        getPaymasterData?: PaymasterActions['getPaymasterData'];
        getPaymasterStubData?: PaymasterActions['getPaymasterStubData'];
      };

  /** Paymaster context to pass to paymaster calls. */
  paymasterContext?: unknown;
}

/**
 * A simple transaction request for `sendTransaction`.
 * Hides UserOperation complexity behind a familiar interface.
 */
export interface GIWASendTransactionParams {
  /** Destination address. */
  to: Address;
  /** ETH value in wei (default: 0n). */
  value?: bigint;
  /** Calldata (default: '0x'). */
  data?: Hex;
}
