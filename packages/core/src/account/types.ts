import type {
  Address,
  Chain,
  Client,
  Hex,
  JsonRpcAccount,
  LocalAccount,
  Transport,
} from 'viem';
import type { SmartAccount, WebAuthnAccount } from 'viem/account-abstraction';

/**
 * Parameters for creating a local (private-key-based) account.
 */
export interface CreateLocalAccountParams {
  /** Hex-encoded private key (with or without 0x prefix). */
  privateKey: Hex;
  /**
   * Opt in to viem's in-memory nonce manager.
   *
   * Left off, viem reads the nonce from the chain before every transaction, which
   * is correct for one-shot use (the CLI) but lets two concurrent sends from the
   * same account read the same nonce — the second is then rejected as a
   * replacement. Pass `true` when a long-lived process sends in parallel.
   *
   * Not the default: the manager keeps state per process, so it is wrong for
   * anything that also sends from the same key elsewhere, and callers with their
   * own nonce strategy need to keep control.
   *
   * @default false
   */
  managedNonce?: boolean;
}

/**
 * Owner types supported by GIWASmartAccount.
 *
 * - `{ type: 'address', address }` — 32 bytes ABI-encoded Ethereum address
 * - `{ type: 'publicKey', x, y }`  — 64 bytes P-256 (secp256r1) public key
 */
export type GIWAOwner =
  | { type: 'address'; address: Address }
  | { type: 'publicKey'; x: Hex; y: Hex };

/**
 * Parameters for creating a GIWA Smart Account.
 */
export interface ToGIWASmartAccountParams {
  /** viem client (must have chain set). */
  client: Client<Transport, Chain>;

  /**
   * Initial owners (at least one required).
   * The `signer` must correspond to `owners[ownerIndex]`.
   * - EOA signer: include `{ type: 'address', address: signer.address }`
   * - WebAuthn signer: include `{ type: 'publicKey', x, y }` from `credentialToOwner()`
   */
  owners: GIWAOwner[];

  /** Factory address for GIWASmartAccountFactory. */
  factoryAddress: Address;

  /**
   * The signer used for signing UserOperations.
   *
   * - `LocalAccount`: signs via ECDSA (for address-type owners)
   * - `WebAuthnAccount`: signs via WebAuthn/Passkey (for publicKey-type owners)
   */
  signer: LocalAccount | WebAuthnAccount;

  /** Salt for deterministic deployment via CREATE2 (default: 0n). Not to be confused with UserOperation nonce. */
  salt?: bigint;

  /** Pre-computed account address (skips on-chain getAddress call). */
  address?: Address;

  /**
   * The index of the owner used for signing.
   * Must correspond to an owner in the `owners` array.
   * Default: 0
   */
  ownerIndex?: number;

  /**
   * EntryPoint contract address override.
   * Default: viem's `entryPoint09Address` (`0x433709009B8330FDa32311DF1C2AFA402eD8D009`)
   */
  entryPointAddress?: Address;
}

/**
 * The account type used throughout @giwa-io/core.
 *
 * - `LocalAccount`: EOA (private-key-based) account
 * - `JsonRpcAccount`: browser wallet (EIP-1193) account — the wallet holds the key
 * - `SmartAccount`: ERC-4337 smart account (requires bundlerUrl in client params)
 */
export type GIWAAccount = LocalAccount | JsonRpcAccount | SmartAccount;

/**
 * Minimal info exposed about an account (safe to log).
 */
export interface AccountInfo {
  address: Address;
  type: string;
  source: string;
}
