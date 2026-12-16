import { decodeEventLog, parseAbi, toEventSelector } from 'viem';
import type { Client, Hash, TransactionReceipt } from 'viem';

import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { sealedReceipt } from './inclusion';

/** The part of a bundler client this needs. */
interface UserOperationWaiter {
  waitForUserOperationReceipt(args: { hash: Hash }): Promise<unknown>;
}

/**
 * Wait for a submitted UserOperation and read its result.
 *
 * Once a UserOperation is submitted, failing to read its result is not a failure
 * of the request — it can still be included. So any problem here (the wait
 * failing, or a bundler answer without the bundle receipt or `success`) is
 * `TX_NOT_CONFIRMED` with the `userOpHash`, which the caller can look up instead
 * of submitting again. So is an answer for a different `userOpHash`.
 *
 * `success` is the operation's own result. The bundle transaction around it can
 * succeed (`receipt.status: 'success'`) while the call inside reverts.
 *
 * @throws {@link GIWAError} `TX_NOT_CONFIRMED` (`details.userOpHash`) when the
 *   result cannot be read.
 */
export async function waitForUserOperation(
  bundlerClient: UserOperationWaiter,
  userOpHash: Hash,
): Promise<{ receipt: TransactionReceipt; success: boolean }> {
  // The submission answer is an RPC value too. Without a valid hash there is
  // nothing to look up — but the operation may still have been accepted, so this
  // is still "do not resubmit", just without a hash to offer.
  if (!isHash(userOpHash)) {
    throw new GIWAError({
      code: GIWAErrorCode.TX_NOT_CONFIRMED,
      message: 'The UserOperation was submitted, but the bundler did not return a valid UserOperation hash, ' +
        'so its outcome cannot be looked up. Do not resubmit before checking the account on a block explorer.',
    });
  }
  let result: unknown;
  try {
    result = await bundlerClient.waitForUserOperationReceipt({ hash: userOpHash });
  } catch (error) {
    throw notConfirmed(userOpHash, 'the bundler receipt could not be read', error);
  }
  const { receipt, success, userOpHash: answered } =
    (result ?? {}) as { receipt?: TransactionReceipt; success?: unknown; userOpHash?: unknown };
  if (!isHash(receipt?.transactionHash) || !isHash(receipt?.blockHash) || typeof success !== 'boolean') {
    throw notConfirmed(userOpHash, 'the bundler returned an incomplete receipt');
  }
  // A successful operation inside a reverted bundle is a contradiction, not a result.
  if (success && receipt.status !== 'success') {
    throw notConfirmed(userOpHash, 'the bundler reported success for a bundle transaction that did not succeed');
  }
  // A receipt for another operation says nothing about this one.
  if (typeof answered !== 'string' || answered.toLowerCase() !== userOpHash.toLowerCase()) {
    throw notConfirmed(userOpHash, 'the bundler returned the receipt of a different UserOperation');
  }
  return { receipt, success };
}

function notConfirmed(userOpHash: Hash, why: string, cause?: unknown): GIWAError {
  return new GIWAError({
    code: GIWAErrorCode.TX_NOT_CONFIRMED,
    message: `UserOperation ${userOpHash} was submitted, but its outcome is not confirmed: ${why}. ` +
      'Do not resubmit — look it up with eth_getUserOperationReceipt on the bundler.',
    details: { userOpHash },
    cause: cause instanceof Error ? cause : undefined,
  });
}

function isHash(value: unknown): value is Hash {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value);
}

/** Emitted by the EntryPoint (v0.6–v0.9) for every UserOperation it runs. */
const userOperationEventAbi = parseAbi([
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
]);
const USER_OPERATION_EVENT = toEventSelector(userOperationEventAbi[0]);

/**
 * Make a UserOperation's failure final before reporting it.
 *
 * The bundler can answer from a preconfirmed bundle transaction, and a
 * preconfirmation's result can change when the block seals — the same reason a
 * reverted EOA receipt is confirmed first. Reporting a failure that later turns
 * into a success would make a caller that retries on failure pay twice.
 *
 * A success is returned as is (its bundle receipt says whether it is sealed). For
 * a failure the bundle transaction's sealed receipt is read from the chain RPC —
 * not the bundler's copy — and the operation's own `success` is taken from the
 * EntryPoint's `UserOperationEvent` in it. Only
 * events emitted by the EntryPoint count — the smart account's (`entryPoint`),
 * or else the contract the bundle transaction called — so a look-alike event
 * from another contract does not.
 *
 * @throws {@link GIWAError} `TX_NOT_CONFIRMED` (`details.userOpHash`) when the
 *   sealed result cannot be read within `timeoutMs`.
 */
export async function settleUserOperation(
  publicClient: Client | undefined,
  userOpHash: Hash,
  result: { receipt: TransactionReceipt; success: boolean },
  { timeoutMs = 5_000, entryPoint }: { timeoutMs?: number; entryPoint?: string } = {},
): Promise<{ receipt: TransactionReceipt; success: boolean }> {
  if (result.success) return result;
  // Without a chain client there is no way to tell a sealed failure from a
  // preconfirmed one, so the failure cannot be reported as final.
  if (!publicClient) {
    throw notConfirmed(userOpHash, 'it failed, and there is no RPC client to check whether that is final');
  }
  // Always re-read the bundle transaction from the chain RPC. The bundler is a
  // separate service: a block hash it reports can resolve without the bundle being
  // in that block, so its `success: false` is not taken on its own.
  const sealed = await sealedReceipt(publicClient, result.receipt.transactionHash, timeoutMs);
  if (!sealed) {
    throw notConfirmed(userOpHash, 'it failed in a preconfirmed bundle, and the sealed result could not be read');
  }
  const success = userOperationSuccess(sealed, userOpHash, entryPoint ?? sealed.to ?? undefined);
  if (success === undefined) {
    throw notConfirmed(userOpHash, 'the sealed bundle transaction has no EntryPoint event for it');
  }
  return { receipt: sealed, success };
}

function userOperationSuccess(receipt: TransactionReceipt, userOpHash: Hash, entryPoint: string | undefined): boolean | undefined {
  const expected = entryPoint?.toLowerCase();
  if (!expected) return undefined;
  for (const log of receipt.logs ?? []) {
    if (log.address?.toLowerCase() !== expected) continue;
    if (log.topics[0] !== USER_OPERATION_EVENT || log.topics[1]?.toLowerCase() !== userOpHash.toLowerCase()) continue;
    try {
      const { args } = decodeEventLog({ abi: userOperationEventAbi, data: log.data, topics: log.topics });
      return args.success;
    } catch {
      return undefined;
    }
  }
  return undefined;
}
