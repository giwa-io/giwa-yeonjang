import type { Hex } from 'viem';
import type { GIWAReadClient } from '../../client/types';
import type { GetVerifiedAddressUidParams } from './types';
import { BaseError } from 'viem';
import { dojangScrollAbi } from './abi';
import { getDojangAddresses } from '../../resources/dojang';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { describeDojangRevert } from './revert';

/**
 * Get the attestation UID for a verified address.
 *
 * NOTE: This contract function reverts if the address is not verified.
 * The revert is caught and wrapped as DOJANG_QUERY_FAILED.
 *
 * @param client - Read-only GIWA client
 * @param params - Address and attester ID to query
 * @returns The bytes32 attestation UID
 * @throws GIWAError DOJANG_ADDRESS_NOT_FOUND if no DojangScroll address for the chain
 * @throws GIWAError DOJANG_QUERY_FAILED on RPC errors or if address is not verified
 */
export async function getVerifiedAddressAttestationUid(
  client: GIWAReadClient,
  params: GetVerifiedAddressUidParams,
): Promise<Hex> {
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
      functionName: 'getVerifiedAddressAttestationUid',
      args: [params.address, params.attesterId],
    });
  } catch (error) {
    const revert = describeDojangRevert(error, {
      zeroUid: `${params.address} has no verified-address Dojang from this attester.`,
    });
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: revert
        ? `Attestation UID query failed: ${revert}`
        : error instanceof BaseError
          ? `Attestation UID query failed: ${error.shortMessage}`
          : 'Failed to query address attestation UID.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}
