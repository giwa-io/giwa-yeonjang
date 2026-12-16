import type { GIWAReadClient } from '../../client/types';
import type { GetVerifiedBalanceParams } from './types';
import { BaseError } from 'viem';
import { dojangScrollAbi } from './abi';
import { getDojangAddresses } from '../../resources/dojang';
import { resolveCoinType } from './coin-type';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { describeDojangRevert } from './revert';

/** Maximum value of a uint64. */
const UINT64_MAX = 18446744073709551615n;

/**
 * Get the verified balance for an address/coinType/snapshot combination.
 *
 * @param client - Read-only GIWA client
 * @param params - Address, coinType (string ticker or raw bigint), snapshot timestamp, attester ID
 * @returns The verified balance as bigint
 * @throws GIWAError DOJANG_INVALID_PARAMS if snapshotAt exceeds uint64 range
 * @throws GIWAError DOJANG_ADDRESS_NOT_FOUND if no DojangScroll address for the chain
 * @throws GIWAError DOJANG_QUERY_FAILED on RPC errors
 */
export async function getVerifiedBalance(
  client: GIWAReadClient,
  params: GetVerifiedBalanceParams,
): Promise<bigint> {
  // Resolve coinType: accept string ticker or raw bigint
  const coinType = resolveCoinType(params.coinType);

  // Validate snapshotAt fits uint64
  if (params.snapshotAt < 0n || params.snapshotAt > UINT64_MAX) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_INVALID_PARAMS,
      message: `snapshotAt must be a uint64 value (0 to 2^64-1), got ${params.snapshotAt}`,
    });
  }

  const addresses = getDojangAddresses(client.chain);
  const contractAddress = params.dojangScrollAddress ?? addresses?.dojangScroll;
  if (!contractAddress) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND,
      message: `No DojangScroll address for chain ${client.chain.id}. Provide dojangScrollAddress.`,
    });
  }

  try {
    return await client.publicClient.readContract({
      address: contractAddress,
      abi: dojangScrollAbi,
      functionName: 'getVerifiedBalance',
      args: [params.address, coinType, params.snapshotAt, params.attesterId],
    });
  } catch (error) {
    // A zero UID here can be the balance attestation or the balance root it
    // references: say no more than that.
    const revert = describeDojangRevert(error, {
      zeroUid: `No verified balance for ${params.address} (coinType ${coinType}, snapshot ${params.snapshotAt}) from this attester, ` +
        'or no balance root for it.',
    });
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: revert
        ? `Balance query failed: ${revert}`
        : error instanceof BaseError
          ? `Balance query failed: ${error.shortMessage}`
          : 'Failed to query verified balance.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}
