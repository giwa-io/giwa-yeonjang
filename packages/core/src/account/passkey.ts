import type { Hex } from 'viem';
import {
  createWebAuthnCredential,
  toWebAuthnAccount,
} from 'viem/account-abstraction';
import type {
  P256Credential,
  CreateWebAuthnCredentialParameters,
  WebAuthnAccount,
} from 'viem/account-abstraction';

import { GIWAError } from '../errors/giwa-error';
import { GIWAErrorCode } from '../errors/types';
import type { GIWAOwner } from './types';

/**
 * Parameters for creating a GIWA Passkey credential.
 */
export interface CreatePasskeyCredentialParams {
  /** Human-readable name for this credential (displayed in browser prompts). */
  name: string;

  /**
   * Credential creation function override.
   * Useful for testing environments that don't have native WebAuthn support.
   *
   * @default window.navigator.credentials.create
   */
  createFn?: CreateWebAuthnCredentialParameters['createFn'];
}

/**
 * Parameters for creating a Passkey account from an existing credential.
 */
export interface ToPasskeyAccountParams {
  /** The P256 credential (from `createPasskeyCredential` or stored). */
  credential: {
    id: string;
    publicKey: Hex;
  };

  /**
   * Credential request function override.
   * Useful for testing environments that don't have native WebAuthn support.
   *
   * @default window.navigator.credentials.get
   */
  getFn?: Parameters<typeof toWebAuthnAccount>[0]['getFn'];

  /** Relying party identifier. */
  rpId?: string;
}

/**
 * Create a WebAuthn (Passkey) credential for use with GIWA Smart Accounts.
 *
 * This function triggers the browser's WebAuthn registration flow.
 * The returned credential contains a P-256 public key that can be used
 * as an owner of a GIWASmartAccount.
 *
 * @example
 * ```ts
 * const credential = await createPasskeyCredential({ name: 'My GIWA Wallet' });
 * const owner = credentialToOwner(credential);
 * // owner = { type: 'publicKey', x: '0x...', y: '0x...' }
 * ```
 */
export async function createPasskeyCredential(
  params: CreatePasskeyCredentialParams,
): Promise<P256Credential> {
  const { name, createFn } = params;

  if (!name) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_PASSKEY_CREATION_FAILED,
      message: 'A name is required for the passkey credential.',
    });
  }

  try {
    return await createWebAuthnCredential({
      name,
      createFn,
    });
  } catch (error) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_PASSKEY_CREATION_FAILED,
      message: 'Failed to create passkey credential.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}

/**
 * Create a WebAuthn account (signer) from a P256 credential.
 *
 * The returned account can be passed as `signer` to `toGIWASmartAccount`.
 *
 * @example
 * ```ts
 * const credential = await createPasskeyCredential({ name: 'My Wallet' });
 * const passkeyAccount = toPasskeyAccount({ credential });
 * const smartAccount = await toGIWASmartAccount({
 *   client,
 *   owners: [credentialToOwner(credential)],
 *   signer: passkeyAccount,
 *   factoryAddress: '0x...',
 * });
 * ```
 */
export function toPasskeyAccount(
  params: ToPasskeyAccountParams,
): WebAuthnAccount {
  const { credential, getFn, rpId } = params;

  if (!credential || !credential.id || !credential.publicKey) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_PASSKEY_INVALID_CREDENTIAL,
      message: 'A valid credential with id and publicKey is required.',
    });
  }

  return toWebAuthnAccount({
    credential: {
      id: credential.id,
      publicKey: credential.publicKey,
    },
    getFn,
    rpId,
  });
}

/**
 * Convert a P256 credential's public key into a GIWAOwner.
 *
 * The public key (128 hex chars without prefix) is split into
 * x (first 32 bytes) and y (last 32 bytes) as expected by
 * the GIWASmartAccount contract's MultiOwnable.
 *
 * @example
 * ```ts
 * const credential = await createPasskeyCredential({ name: 'My Wallet' });
 * const owner = credentialToOwner(credential);
 * // { type: 'publicKey', x: '0x...', y: '0x...' }
 * ```
 */
export function credentialToOwner(
  credential: { publicKey: Hex },
): GIWAOwner {
  const { publicKey } = credential;

  if (!publicKey) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_PASSKEY_INVALID_CREDENTIAL,
      message: 'Credential publicKey is required.',
    });
  }

  // publicKey from viem is hex without 0x prefix, 128 hex chars = 64 bytes (x || y)
  const pk = publicKey.startsWith('0x') ? publicKey.slice(2) : publicKey;

  if (pk.length !== 128) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_PASSKEY_INVALID_CREDENTIAL,
      message: `Invalid P256 public key length. Expected 64 bytes (128 hex chars), got ${pk.length / 2} bytes.`,
      details: { receivedLength: pk.length },
    });
  }

  const x = `0x${pk.slice(0, 64)}` as Hex;
  const y = `0x${pk.slice(64)}` as Hex;

  return { type: 'publicKey', x, y };
}
