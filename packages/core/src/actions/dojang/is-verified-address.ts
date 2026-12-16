import type { GIWAReadClient } from '../../client/types';
import type { IsVerifiedAddressParams } from './types';
import { BaseError } from 'viem';
import { dojangScrollAbi } from './abi';
import { getDojangAddresses } from '../../resources/dojang';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';

/**
 * Check whether an address is verified by a specific attester on the DojangScroll contract.
 *
 * @param client - Read-only GIWA client
 * @param params - Address and attester ID to query
 * @returns true if the address is verified, false otherwise
 * @throws GIWAError DOJANG_ADDRESS_NOT_FOUND if no DojangScroll address for the chain
 * @throws GIWAError DOJANG_QUERY_FAILED on RPC errors
 */
export async function isVerifiedAddress(
  client: GIWAReadClient,
  params: IsVerifiedAddressParams,
): Promise<boolean> {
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
      functionName: 'isVerified',
      args: [params.address, params.attesterId],
    });
  } catch (error) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: error instanceof BaseError
        ? `Verification query failed: ${error.shortMessage}`
        : 'Failed to query address verification status.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}
