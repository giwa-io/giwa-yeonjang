import type { Chain, Client, Hex } from 'viem';
import { createPublicClient, http } from 'viem';
import { giwaSepolia } from 'viem/chains';
import {
  createBundlerClient,
} from 'viem/account-abstraction';
import type { BundlerClient, SmartAccount } from 'viem/account-abstraction';

import { GIWAError } from '../errors/giwa-error';
import { GIWAErrorCode } from '../errors/types';
import type {
  CreateGIWABundlerClientParams,
  GIWASendTransactionParams,
} from './types';
import { settleUserOperation, waitForUserOperation } from '../actions/transaction/user-operation';
import { submit } from '../actions/submission';

/**
 * Create a GIWA Bundler Client for sending UserOperations.
 *
 * Wraps viem's `createBundlerClient` with GIWA defaults and structured error handling.
 *
 * @example
 * ```ts
 * import { toGIWASmartAccount, createGIWABundlerClient } from '@giwa-io/core';
 *
 * const smartAccount = await toGIWASmartAccount({ ... });
 * const bundlerClient = createGIWABundlerClient({
 *   account: smartAccount,
 *   bundlerUrl: 'https://bundler.example.com',
 * });
 *
 * const hash = await bundlerClient.sendUserOperation({
 *   calls: [{ to: '0x...', value: 1n }],
 * });
 * ```
 */
export function createGIWABundlerClient(
  params: CreateGIWABundlerClientParams,
): BundlerClient {
  const {
    account,
    chain = giwaSepolia,
    bundlerUrl,
    rpcUrl,
    paymaster,
    paymasterContext,
  } = params;

  if (!account) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_BUNDLER_CLIENT_FAILED,
      message: 'A smart account is required to create a bundler client.',
    });
  }

  if (!bundlerUrl) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_BUNDLER_CLIENT_FAILED,
      message: 'A bundler URL is required.',
    });
  }

  try {
    const client = createPublicClient({
      chain: chain as Chain,
      transport: http(rpcUrl),
    });

    return createBundlerClient({
      account,
      client,
      chain: chain as Chain,
      transport: http(bundlerUrl),
      paymaster,
      paymasterContext,
    });
    /* c8 ignore start -- defensive: bundler client creation rarely throws */
  } catch (error) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_BUNDLER_CLIENT_FAILED,
      message: 'Failed to create GIWA bundler client.',
      cause: error instanceof Error ? error : undefined,
    });
  }
  /* c8 ignore stop */
}

/**
 * Send a simple transaction via UserOperation.
 *
 * This is a high-level API that hides UserOperation complexity.
 * Under the hood it builds a UserOperation with the given call,
 * sends it through the bundler, and waits for the receipt.
 *
 * @example
 * ```ts
 * const txHash = await sendTransaction(bundlerClient, {
 *   to: '0x...',
 *   value: 1000n,
 * });
 * ```
 *
 * @returns The transaction hash of the executed UserOperation.
 * @throws {@link GIWAError} `AA_SEND_USER_OP_FAILED` when sending fails or the
 *   operation's call reverted (`details.userOpHash`), `TX_NOT_CONFIRMED`
 *   (`details.userOpHash`) when it was submitted but its result cannot be read.
 */
export async function sendTransaction(
  bundlerClient: BundlerClient<any, any, SmartAccount>,
  params: GIWASendTransactionParams,
): Promise<Hex> {
  const { to, value = 0n, data = '0x' } = params;

  if (!to) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_SEND_USER_OP_FAILED,
      message: 'Destination address (to) is required.',
    });
  }

  let userOpHash: Hex;
  try {
    userOpHash = await submit(() => bundlerClient.sendUserOperation({
      calls: [{ to, value, data }],
    }), 'UserOperation', bundlerClient);
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.AA_SEND_USER_OP_FAILED,
      message: 'Failed to send transaction via UserOperation.',
      cause: error instanceof Error ? error : undefined,
      details: { to, value: value.toString(), data },
    });
  }

  // Submitted: an unreadable result is TX_NOT_CONFIRMED with the userOpHash, not a
  // failure to send.
  // A failure from a preconfirmed bundle is confirmed against the sealed one
  // first, with the RPC client the bundler client was created with.
  // The execution client, as viem picks it: the bundler client's own, else the
  // smart account's.
  const execution = (bundlerClient as { client?: Client }).client
    ?? (bundlerClient.account as { client?: Client } | undefined)?.client;
  const { receipt, success } = await settleUserOperation(
    execution,
    userOpHash,
    await waitForUserOperation(bundlerClient, userOpHash),
    { entryPoint: bundlerClient.account?.entryPoint?.address },
  );
  if (!success) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_SEND_USER_OP_FAILED,
      message: `UserOperation ${userOpHash} was included in ${receipt.transactionHash}, but its call reverted.`,
      details: { to, value: value.toString(), data, userOpHash, hash: receipt.transactionHash },
    });
  }
  return receipt.transactionHash;
}
