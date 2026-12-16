import type { GIWAReadClient } from '../../client/types';
import type { IsVerifiedCodeParams } from './types';
import { BaseError } from 'viem';
import { dojangScrollAbi } from './abi';
import { getDojangAddresses } from '../../resources/dojang';
import { canonicalizeDomain } from './coin-type';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';

/**
 * Check whether a code hash is verified for a specific domain by an attester.
 *
 * The domain is canonicalized (trimmed, spaces removed, lowercased) before
 * being sent to the DojangScroll contract, per the VerifyCodeSpec.
 *
 * @param client - Read-only GIWA client
 * @param params - Code hash, domain, and attester ID to query
 * @returns true if the code is verified, false otherwise
 * @throws GIWAError DOJANG_ADDRESS_NOT_FOUND if no DojangScroll address for the chain
 * @throws GIWAError DOJANG_QUERY_FAILED on RPC errors
 */
export async function isVerifiedCode(
  client: GIWAReadClient,
  params: IsVerifiedCodeParams,
): Promise<boolean> {
  const addresses = getDojangAddresses(client.chain);
  const contractAddress = params.dojangScrollAddress ?? addresses?.dojangScroll;
  if (!contractAddress) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND,
      message: `No DojangScroll address for chain ${client.chain.id}. Provide dojangScrollAddress.`,
    });
  }

  // Canonicalize the domain the same way VerifyCodeSpec does, or the hash never matches.
  const canonicalDomain = canonicalizeDomain(params.domain);

  try {
    return await client.publicClient.readContract({
      address: contractAddress,
      abi: dojangScrollAbi,
      functionName: 'isVerifiedCode',
      args: [params.codeHash, canonicalDomain, params.attesterId],
    });
  } catch (error) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: error instanceof BaseError
        ? `Code verification query failed: ${error.shortMessage}`
        : 'Failed to query code verification status.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}
