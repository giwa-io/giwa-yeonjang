import type { Hex } from 'viem';
import type { GIWAReadClient } from '../../client/types';
import type { ListAttestationsParams } from './types';
import { zeroHash, BaseError } from 'viem';
import { attestationIndexerAbi } from './abi';
import { getDojangAddresses } from '../../resources/dojang';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';

/**
 * List attestation UIDs by schema and attester, optionally filtered by key.
 *
 * Uses the AttestationIndexer contract's getAttestationUids function.
 * When no key is provided, queries only the zero bytes32 bucket (keyless
 * attestations). Balance and BalanceRoot use getBalanceAttestationKey instead.
 * The index is historical: returned UIDs may have expired or been revoked.
 *
 * @param client - Read-only GIWA client
 * @param params - Schema UID, attester address, optional key filter
 * @returns Array of attestation UIDs (bytes32)
 * @throws GIWAError DOJANG_ADDRESS_NOT_FOUND if no AttestationIndexer address for the chain
 * @throws GIWAError DOJANG_QUERY_FAILED on RPC errors
 */
export async function listAttestations(
  client: GIWAReadClient,
  params: ListAttestationsParams,
): Promise<Hex[]> {
  const addresses = getDojangAddresses(client.chain);
  const contractAddress = params.attestationIndexerAddress ?? addresses?.attestationIndexer;
  if (!contractAddress) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND,
      message: `No AttestationIndexer address for chain ${client.chain.id}. Provide attestationIndexerAddress.`,
    });
  }

  try {
    const key = params.key ?? zeroHash;
    return await client.publicClient.readContract({
      address: contractAddress,
      abi: attestationIndexerAbi,
      functionName: 'getAttestationUids',
      args: [params.schemaUid, params.attester, key],
    }) as Hex[];
  } catch (error) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: error instanceof BaseError
        ? `Attestation list query failed: ${error.shortMessage}`
        : 'Failed to list attestations.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}
