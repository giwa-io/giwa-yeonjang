import type { GIWAReadClient } from '../../client/types';
import type { GetAttestationParams, Attestation } from './types';
import { BaseError } from 'viem';
import { easAbi } from './abi';
import { PREDEPLOYS } from './constants';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';

/**
 * Read the full on-chain EAS attestation record by UID.
 *
 * Calls EAS.getAttestation(uid) directly (EAS is an OP-Stack predeploy). Useful
 * for rendering issuance history / member lists from on-chain data: combine with
 * `listAttestations` (which returns UIDs) to resolve each UID to its recipient,
 * issuance time, expiration, and revocation status.
 *
 * A non-existent UID returns a zeroed record (uid = 0x000…0); callers should
 * treat `attestation.uid === zeroHash` as "not found". Note that a valid
 * attestation may legitimately have a zero-address recipient, so recipient must
 * not be used as an existence signal.
 *
 * @param client - Read-only GIWA client
 * @param params - The attestation UID (+ optional EAS address override)
 * @returns The full attestation record
 * @throws GIWAError DOJANG_QUERY_FAILED on RPC errors
 */
export async function getAttestation(
  client: GIWAReadClient,
  params: GetAttestationParams,
): Promise<Attestation> {
  const easAddress = params.easAddress ?? PREDEPLOYS.EAS;
  try {
    const result = await client.publicClient.readContract({
      address: easAddress,
      abi: easAbi,
      functionName: 'getAttestation',
      args: [params.uid],
    });
    return result as Attestation;
  } catch (error) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: error instanceof BaseError
        ? `Attestation read failed: ${error.shortMessage}`
        : 'Failed to read attestation.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}
