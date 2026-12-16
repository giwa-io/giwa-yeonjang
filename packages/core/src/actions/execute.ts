import type { Address, Hash, Hex, LocalAccount, TransactionReceipt } from 'viem';

import type { GIWAClient } from '../client/types';
import { waitForReceipt } from './transaction/inclusion';
import { submit } from './submission';
import { settleUserOperation, waitForUserOperation } from './transaction/user-operation';

export interface ExecuteCallParams {
  to: Address;
  value: bigint;
  data?: Hex;
}

export interface ExecuteCallResult {
  hash: Hash;
  receipt: TransactionReceipt;
  /** Set for a smart-account call: the UserOperation that was submitted. */
  userOpHash?: Hash;
}

/**
 * Message and details for a call whose receipt says it reverted.
 *
 * `eoaMessage` is for a plain transaction. For a UserOperation that sentence would
 * mislead — the bundle transaction can succeed while the operation inside it
 * failed, so `tx get` on its hash shows success — so the message names the
 * operation, both hashes, and how to look the operation up instead.
 *
 * @param operation - What the call was, for the UserOperation message ("ETH transfer").
 */
export function revertedCall(
  result: ExecuteCallResult,
  operation: string,
  eoaMessage: string,
): { message: string; details: { hash: Hash; userOpHash?: Hash } } {
  if (!result.userOpHash) return { message: eoaMessage, details: { hash: result.hash } };
  return {
    message: `${operation} failed: UserOperation ${result.userOpHash} reverted inside bundle transaction ` +
      `${result.hash}. Look the UserOperation up with eth_getUserOperationReceipt on the bundler; ` +
      'the bundle transaction itself may show success.',
    details: { hash: result.hash, userOpHash: result.userOpHash },
  };
}

/**
 * Internal helper that routes a transaction call through the appropriate path
 * based on the client's account type.
 *
 * - EOA: walletClient.sendTransaction → waitForReceipt (preconfirmation-aware)
 * - SmartAccount: bundlerClient.sendUserOperation → waitForUserOperationReceipt
 *
 * Either way, once the transaction or UserOperation is submitted, an unknown
 * outcome is `TX_NOT_CONFIRMED` (with `hash` or `userOpHash`), never a plain failure.
 * For a UserOperation, `receipt.status` is `'reverted'` when the operation itself
 * failed (`success: false`), even if the bundle transaction succeeded.
 */
export async function executeCall(
  client: GIWAClient,
  params: ExecuteCallParams,
): Promise<ExecuteCallResult> {
  if (client.bundlerClient) {
    // SmartAccount path
    const userOpHash = await submit(() => client.bundlerClient!.sendUserOperation({
      calls: [{ to: params.to, value: params.value, data: params.data ?? '0x' }],
    }), 'UserOperation', client);

    const { receipt, success } = await settleUserOperation(
      client.publicClient,
      userOpHash,
      await waitForUserOperation(client.bundlerClient, userOpHash),
      { entryPoint: (client.account as { entryPoint?: { address?: string } } | undefined)?.entryPoint?.address },
    );
    return {
      hash: receipt.transactionHash,
      // The callers' revert checks read receipt.status. For a UserOperation that
      // must be the operation's own result: the bundle transaction can succeed
      // while the call inside reverts.
      receipt: success ? receipt : { ...receipt, status: 'reverted' },
      userOpHash,
    };
  }

  // EOA path
  const sentHash = await submit(() => client.walletClient!.sendTransaction({
    to: params.to,
    value: params.value,
    data: params.data,
    account: client.account as LocalAccount,
    chain: client.chain,
  }), 'transaction', client);

  const receipt = await waitForReceipt(client.publicClient, sentHash);

  // After a speed-up the receipt belongs to the replacement: report that hash, the
  // one a lookup will find.
  return { hash: receipt.transactionHash, receipt };
}
