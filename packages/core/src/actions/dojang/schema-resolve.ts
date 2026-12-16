import type { Address, Hex } from 'viem';
import type { GIWAClient } from '../../client/types';
import { zeroHash, BaseError } from 'viem';
import { schemaBookAbi } from './abi';
import { getDojangAddresses } from '../../resources/dojang';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';

/**
 * Resolve the EAS schema UID from a DojangSchemaId via SchemaBook.getSchemaUid.
 *
 * Shared by attest and revoke actions — both must target the same schema the
 * attestation was (or will be) issued under. Queried at runtime rather than
 * hardcoded, so a SchemaBook update cannot leave the SDK on a stale UID.
 *
 * Schema resolution is a read operation performed before any state-changing
 * transaction, so failures default to `DOJANG_QUERY_FAILED`. A missing
 * SchemaBook address always throws `DOJANG_ADDRESS_NOT_FOUND` regardless of
 * `errorCode`, since it is a configuration error, not a query failure.
 *
 * @param client - GIWA client
 * @param schemaId - DojangSchemaId (bytes32) to resolve
 * @param options - Optional SchemaBook address override + error code for query failures
 * @returns The resolved EAS schema UID (never zeroHash)
 * @throws GIWAError DOJANG_ADDRESS_NOT_FOUND when no SchemaBook address is available
 * @throws GIWAError (errorCode, default DOJANG_QUERY_FAILED) when the schema is unregistered or the read fails
 */
export async function resolveSchemaUid(
  client: GIWAClient,
  schemaId: Hex,
  options: {
    schemaBookAddress?: Address;
    errorCode?: GIWAErrorCode;
  } = {},
): Promise<Hex> {
  const { schemaBookAddress, errorCode = GIWAErrorCode.DOJANG_QUERY_FAILED } = options;
  const addresses = getDojangAddresses(client.chain);
  const bookAddress = schemaBookAddress ?? addresses?.schemaBook;
  if (!bookAddress) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND,
      message: `No SchemaBook address for chain ${client.chain.id}. Provide schemaBookAddress.`,
    });
  }
  try {
    const uid = await client.publicClient.readContract({
      address: bookAddress,
      abi: schemaBookAbi,
      functionName: 'getSchemaUid',
      args: [schemaId],
    }) as Hex;
    if (uid === zeroHash) {
      throw new GIWAError({
        code: errorCode,
        message: `Schema not registered: ${schemaId}`,
      });
    }
    return uid;
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: errorCode,
      message: error instanceof BaseError
        ? `Schema resolution failed: ${error.shortMessage}`
        : 'Failed to resolve schema UID.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}
