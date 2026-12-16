import { isAddress, getAddress, formatEther, BaseError } from 'viem';

import type { GIWAReadClient } from '../../client/types';
import type { GetBalanceParams, BalanceResult } from './types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';

/**
 * Fetch the native ETH balance for a given address.
 *
 * Validates the address, queries the RPC node via the read-only client,
 * and returns both the raw `bigint` balance and a human-readable formatted string.
 *
 * @param client - A read-only GIWA client with RPC access.
 * @param params - Parameters containing the target address.
 * @returns A {@link BalanceResult} with address, raw balance, and formatted ETH string.
 *
 * @throws {GIWAError} `BALANCE_INVALID_ADDRESS` if the address is not valid.
 * @throws {GIWAError} `BALANCE_FAILED` if the RPC call fails.
 *
 * @example
 * ```ts
 * const result = await getBalance(client, {
 *   address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
 * });
 * console.log(result.formatted); // "1.5"
 * ```
 */
export async function getBalance(
  client: GIWAReadClient,
  params: GetBalanceParams,
): Promise<BalanceResult> {
  if (!isAddress(params.address)) {
    throw new GIWAError({
      code: GIWAErrorCode.BALANCE_INVALID_ADDRESS,
      message: 'Invalid address.',
      details: { field: 'address', received: params.address },
    });
  }

  try {
    const normalizedAddress = getAddress(params.address);
    const balance = await client.publicClient.getBalance({ address: normalizedAddress });

    return {
      address: normalizedAddress,
      balance,
      formatted: formatEther(balance),
    };
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.BALANCE_FAILED,
      message: error instanceof BaseError
        ? `Balance query failed: ${error.shortMessage}`
        : 'Failed to fetch ETH balance.',
      cause: error instanceof Error ? error : undefined,
      details: { address: params.address },
    });
  }
}
