import type { Hex } from 'viem';
import { privateKeyToAccount, nonceManager } from 'viem/accounts';

import { GIWAError } from '../errors/giwa-error';
import { GIWAErrorCode } from '../errors/types';
import type { CreateLocalAccountParams, GIWAAccount } from './types';

/**
 * Create a local account from a hex-encoded private key.
 *
 * Wraps viem's `privateKeyToAccount` with structured error handling.
 *
 * @example
 * ```ts
 * const account = createLocalAccount({
 *   privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
 * });
 * console.log(account.address);
 * ```
 */
export function createLocalAccount(params: CreateLocalAccountParams): GIWAAccount {
  const { privateKey, managedNonce = false } = params;

  if (!privateKey) {
    throw new GIWAError({
      code: GIWAErrorCode.ACCOUNT_INVALID_PRIVATE_KEY,
      message: 'Private key is required.',
    });
  }

  // Normalise: ensure 0x prefix
  const normalised: Hex = privateKey.startsWith('0x')
    ? privateKey
    : (`0x${privateKey}` as Hex);

  // Validate hex format (0x + 64 hex chars = 32 bytes)
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalised)) {
    throw new GIWAError({
      code: GIWAErrorCode.ACCOUNT_INVALID_PRIVATE_KEY,
      message: 'Invalid private key format. Expected 32-byte hex string.',
      details: { receivedLength: normalised.length },
    });
  }

  try {
    // Without a nonceManager viem reads the nonce per transaction, which is the
    // right default here: the CLI is one-shot, and a shared manager would be wrong
    // for a key that is also used elsewhere. Callers sending concurrently from a
    // long-lived process opt in.
    return managedNonce ? privateKeyToAccount(normalised, { nonceManager }) : privateKeyToAccount(normalised);
    /* c8 ignore start -- defensive: regex already validates format */
  } catch (error) {
    throw new GIWAError({
      code: GIWAErrorCode.ACCOUNT_INVALID_PRIVATE_KEY,
      message: 'Failed to create account from private key.',
      cause: error instanceof Error ? error : undefined,
    });
  }
  /* c8 ignore stop */
}
