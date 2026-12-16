import { isAddress, getAddress, BaseError } from 'viem';

import type { GIWAClient } from '../../client/types';
import type { TransferEthParams, TransferResult } from './types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { executeCall, revertedCall } from '../execute';
import { parseExactAmount } from './amount';

/**
 * Transfer native ETH from the client's account to a recipient address.
 *
 * Accepts amount as either a raw `bigint` (wei) or a human-readable `string`
 * (e.g. `"1.5"`) in ETH. A string that cannot be expressed exactly in wei (more
 * than 18 decimal places, not counting trailing zeros) is rejected rather than
 * rounded, so what is sent is exactly what was given. Validates inputs, sends the
 * transaction, waits for the receipt, and returns a {@link TransferResult}.
 *
 * Works with both EOA and SmartAccount clients. For SmartAccount, the transfer
 * is sent as a UserOperation via the bundler.
 *
 * @param client - The GIWA client with wallet and public capabilities.
 * @param params - Transfer parameters (recipient address and amount).
 * @returns The transaction hash, receipt, and convenience from/to addresses.
 *
 * @throws {GIWAError} `TRANSFER_INVALID_ADDRESS` if `to` is not a valid address.
 * @throws {GIWAError} `TRANSFER_INVALID_AMOUNT` if amount is zero, negative, unparseable, or
 *   cannot be expressed exactly in wei.
 * @throws {GIWAError} `TRANSFER_FAILED` if the transaction reverts or an RPC error occurs.
 *
 * @example
 * ```ts
 * const result = await transferEth(client, {
 *   to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
 *   amount: '1.5', // 1.5 ETH
 * });
 * console.log(result.hash); // 0x...
 * ```
 */
export async function transferEth(
  client: GIWAClient,
  params: TransferEthParams,
): Promise<TransferResult> {
  // 1. Validate recipient address
  if (!isAddress(params.to)) {
    throw new GIWAError({
      code: GIWAErrorCode.TRANSFER_INVALID_ADDRESS,
      message: 'Invalid recipient address.',
      details: { field: 'to', received: params.to },
    });
  }

  // 2. Parse and validate amount
  let value: bigint;

  if (typeof params.amount === 'string') {
    // Validate non-empty
    if (params.amount.trim() === '') {
      throw new GIWAError({
        code: GIWAErrorCode.TRANSFER_INVALID_AMOUNT,
        message: 'Transfer amount must be a non-empty numeric string.',
        details: { received: params.amount },
      });
    }

    value = parseExactAmount(params.amount, 18, 'ETH');
  } else {
    value = params.amount;
  }

  // 3. Validate amount > 0
  if (value <= 0n) {
    throw new GIWAError({
      code: GIWAErrorCode.TRANSFER_INVALID_AMOUNT,
      message: 'Transfer amount must be greater than zero.',
      details: { received: value.toString() },
    });
  }

  // 4. Execute transaction
  try {
    const normalizedTo = getAddress(params.to);

    const result = await executeCall(client, { to: normalizedTo, value });
    const { hash, receipt } = result;

    // 5. Check receipt status
    if (receipt.status === 'reverted') {
      const reverted = revertedCall(result, 'ETH transfer', 'ETH transfer transaction reverted.');
      throw new GIWAError({
        code: GIWAErrorCode.TRANSFER_FAILED,
        message: reverted.message,
        details: reverted.details,
      });
    }

    // 6. Return result
    return {
      hash,
      receipt,
      ...(result.userOpHash && { userOpHash: result.userOpHash }),
      from: getAddress(client.address),
      to: normalizedTo,
    };
  } catch (error) {
    // Re-throw GIWAError without wrapping
    if (error instanceof GIWAError) throw error;

    // Wrap unexpected errors
    throw new GIWAError({
      code: GIWAErrorCode.TRANSFER_FAILED,
      message: error instanceof BaseError
        ? `ETH transfer failed: ${error.shortMessage}`
        : 'Failed to transfer ETH.',
      cause: error instanceof Error ? error : undefined,
      details: { to: params.to },
    });
  }
}
