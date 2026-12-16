import type { Address, Hex } from 'viem';
import type { GIWAClient } from '../../client/types';
import type { RevokeVerifiedAddressParams, AttestResult } from './types';
import { encodeFunctionData, zeroHash, BaseError } from 'viem';
import { easAbi } from './abi';
import { PREDEPLOYS, DOJANG_SCHEMA_IDS } from './constants';
import { resolveSchemaUid } from './schema-resolve';
import { getAttestation } from './get-attestation';
import { executeCall, revertedCall } from '../execute';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';

/**
 * Preflight-check the target attestation before sending an on-chain revoke.
 *
 * EAS.revoke() reverts for several distinct reasons (nonexistent UID, wrong
 * attester, non-revocable schema, already revoked). On-chain those all surface
 * as one opaque "reverted" error, so we read the attestation first and fail with
 * a specific reason — turning a wasted gas-consuming revert into an actionable
 * client-side error. Callers that want to skip the extra RPC read can catch the
 * on-chain revert instead.
 *
 * @throws GIWAError DOJANG_REVOKE_FAILED with a specific reason when the target
 *   cannot be revoked by this caller.
 */
async function preflightRevocable(
  client: GIWAClient,
  uid: Hex,
  schemaUid: Hex,
  easAddress: Address,
): Promise<void> {
  const attestation = await getAttestation(client, { uid, easAddress });

  // A non-existent UID returns a zeroed record (uid === zeroHash). A valid
  // attestation may legitimately have a zero-address recipient, so recipient is
  // NOT used for existence — that would block real revocations.
  if (attestation.uid === zeroHash) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_REVOKE_FAILED,
      message: `Attestation not found: ${uid}`,
    });
  }
  // EAS.revoke targets a specific schema; revoking a UID that belongs to a
  // different schema (e.g. a balance/code attestation) would revert on-chain.
  if (attestation.schema.toLowerCase() !== schemaUid.toLowerCase()) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_REVOKE_FAILED,
      message: `Attestation schema mismatch: ${uid} belongs to schema ${attestation.schema}, not the Verified Address schema ${schemaUid}.`,
    });
  }
  if (attestation.revocationTime > 0n) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_REVOKE_FAILED,
      message: `Attestation already revoked: ${uid}`,
    });
  }
  if (!attestation.revocable) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_REVOKE_FAILED,
      message: `Attestation is not revocable: ${uid}`,
    });
  }
  if (attestation.attester.toLowerCase() !== client.address.toLowerCase()) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_REVOKE_FAILED,
      message: `Only the original attester (${attestation.attester}) can revoke this attestation; connected wallet is ${client.address}.`,
    });
  }
}

/**
 * Revoke a Verified Address attestation via EAS.revoke().
 *
 * Resolves the ADDRESS_DOJANG schema UID at runtime, preflight-checks that the
 * target attestation exists and can be revoked by the connected wallet, then
 * sends EAS.revoke() with the target attestation UID. The caller (client.account)
 * MUST be the original attester of `uid` and the attestation must have been
 * issued as `revocable: true`, otherwise EAS reverts.
 *
 * @param client - GIWA client (the connected wallet signs the revocation)
 * @param params - The attestation UID to revoke (+ optional address overrides)
 * @returns Transaction hash and receipt
 * @throws GIWAError DOJANG_REVOKE_FAILED on preflight failure, revert, or RPC error
 */
export async function revokeVerifiedAddress(
  client: GIWAClient,
  params: RevokeVerifiedAddressParams,
): Promise<AttestResult> {
  const schemaUid = await resolveSchemaUid(
    client, DOJANG_SCHEMA_IDS.ADDRESS_DOJANG,
    { schemaBookAddress: params.schemaBookAddress, errorCode: GIWAErrorCode.DOJANG_QUERY_FAILED },
  );
  const easAddress = params.easAddress ?? PREDEPLOYS.EAS;

  // Fail early with a specific reason instead of an opaque on-chain revert.
  await preflightRevocable(client, params.uid, schemaUid, easAddress);

  const data = encodeFunctionData({
    abi: easAbi,
    functionName: 'revoke',
    args: [{
      schema: schemaUid,
      data: {
        uid: params.uid,
        value: 0n,
      },
    }],
  });

  try {
    const result = await executeCall(client, {
      to: easAddress,
      value: 0n,
      data,
    });
    const { hash, receipt } = result;
    if (receipt.status === 'reverted') {
      const reverted = revertedCall(result, 'Revocation', 'Revocation transaction reverted on-chain.');
      throw new GIWAError({
        code: GIWAErrorCode.DOJANG_REVOKE_FAILED,
        message: reverted.message,
        details: reverted.details,
      });
    }
    return { hash, receipt, ...(result.userOpHash && { userOpHash: result.userOpHash }) };
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_REVOKE_FAILED,
      message: error instanceof BaseError
        ? `Revocation failed: ${error.shortMessage}`
        : 'Failed to submit revocation.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}
