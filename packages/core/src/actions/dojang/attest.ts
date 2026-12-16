import type { Address, Hex } from 'viem';
import type { GIWAClient } from '../../client/types';
import type {
  AttestVerifiedAddressParams,
  AttestVerifiedBalanceParams,
  AttestVerifiedCodeParams,
  AttestResult,
} from './types';
import {
  encodeFunctionData,
  encodeAbiParameters,
  parseAbi,
  parseAbiParameters,
  zeroHash,
  BaseError,
  zeroAddress,
} from 'viem';
import { easAbi, dojangScrollAbi, dojangAttesterBookAbi } from './abi';
import { PREDEPLOYS, DOJANG_SCHEMA_IDS } from './constants';
import { getDojangAddresses } from '../../resources/dojang';
import { resolveCoinType, canonicalizeDomain } from './coin-type';
import { resolveSchemaUid } from './schema-resolve';
import { executeCall, revertedCall } from '../execute';
import { GIWAError } from '../../errors/giwa-error';
import { describeDojangRevert } from './revert';
import { getAttestation } from './get-attestation';
import { GIWAErrorCode } from '../../errors/types';

/** Maximum value of a uint64. */
const UINT64_MAX = 18446744073709551615n;

/**
 * Resolve the BalanceRoot attestation UID for a given coinType/snapshotAt/attesterId.
 * Used to set refUID when issuing Balance attestations.
 */
async function resolveBalanceRootUid(
  client: GIWAClient,
  coinType: bigint,
  snapshotAt: bigint,
  attesterId: Hex,
  dojangScrollAddress?: Address,
): Promise<Hex> {
  const addresses = getDojangAddresses(client.chain);
  const scrollAddress = dojangScrollAddress ?? addresses?.dojangScroll;
  if (!scrollAddress) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND,
      message: `No DojangScroll address for chain ${client.chain.id}. Provide dojangScrollAddress in params.`,
    });
  }
  try {
    return await client.publicClient.readContract({
      address: scrollAddress,
      abi: dojangScrollAbi,
      functionName: 'getBalanceRootAttestationUid',
      args: [coinType, snapshotAt, attesterId],
    }) as Hex;
  } catch (error) {
    const revert = describeDojangRevert(error, {
      zeroUid: `No balance root for coinType ${coinType} at snapshot ${snapshotAt} from this attester.`,
    });
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: revert
        ? `BalanceRoot lookup failed: ${revert}`
        : error instanceof BaseError
          ? `BalanceRoot lookup failed: ${error.shortMessage}`
          : 'Failed to resolve BalanceRoot attestation UID.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}

/** DojangScroll's own DojangAttesterBook getter (0.5.1; the published ABI predates it). */
const scrollBookAbi = parseAbi(['function _dojangAttesterBook() view returns (address)']);

/**
 * The DojangAttesterBook the DojangScroll at `scrollAddress` reads attesters from
 * — not the chain's default when the Scroll is another deployment or its Book was
 * replaced. A given Book that is not the Scroll's would check the wrong registry:
 * refused. Any failure to read it (a revert, a gas error, a rate limit) stops the
 * attestation: checking another Book could pass a signer the Scroll's own Book
 * refuses, and the balance could then not be read back.
 */
async function scrollAttesterBook(client: GIWAClient, scrollAddress: Address | undefined, given: Address | undefined): Promise<Address | undefined> {
  const scroll = scrollAddress ?? getDojangAddresses(client.chain)?.dojangScroll;
  if (!scroll) return given;
  let linked: Address;
  try {
    linked = await client.publicClient.readContract({ address: scroll, abi: scrollBookAbi, functionName: '_dojangAttesterBook' });
  } catch (error) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: error instanceof BaseError
        ? `DojangScroll's attester book lookup failed: ${error.shortMessage}`
        : "Failed to look up DojangScroll's attester book.",
      cause: error instanceof Error ? error : undefined,
    });
  }
  if (given && given.toLowerCase() !== linked.toLowerCase()) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_INVALID_PARAMS,
      message: `dojangAttesterBookAddress ${given} is not the DojangAttesterBook DojangScroll ${scroll} reads (${linked}).`,
      details: { dojangAttesterBookAddress: given, scrollAttesterBook: linked, dojangScrollAddress: scroll },
    });
  }
  return linked;
}

/**
 * Fail before sending when `attesterId` is not registered to the signing account:
 * EAS records the signer as the attester, so the attestation would be indexed
 * under the signer and a lookup with `attesterId` would not find it.
 */
async function assertSignerIsAttester(client: GIWAClient, attesterId: Hex | undefined, bookAddress?: Address): Promise<void> {
  if (!attesterId) return;
  const book = bookAddress ?? getDojangAddresses(client.chain)?.dojangAttesterBook;
  if (!book) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND,
      message: `No DojangAttesterBook address for chain ${client.chain.id}. Provide dojangAttesterBookAddress.`,
    });
  }
  let registered: Address;
  try {
    registered = await client.publicClient.readContract({
      address: book,
      abi: dojangAttesterBookAbi,
      functionName: 'getAttester',
      args: [attesterId],
    }) as Address;
  } catch (error) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: error instanceof BaseError
        ? `Attester lookup failed: ${error.shortMessage}`
        : 'Failed to look up the attester.',
      cause: error instanceof Error ? error : undefined,
    });
  }
  if (registered.toLowerCase() !== client.address.toLowerCase()) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_INVALID_PARAMS,
      message: registered.toLowerCase() === zeroAddress
        ? `Attester ${attesterId} is not registered in the DojangAttesterBook.`
        : `Attester ${attesterId} is registered to ${registered}, but this client signs as ${client.address}: ` +
          'the attestation would be recorded under the signer, and a lookup with this attester ID would not find it.',
      details: { attesterId, registered, signer: client.address },
    });
  }
}

/**
 * Build and execute EAS.attest() via executeCall.
 */
async function executeAttest(
  client: GIWAClient,
  schemaUid: Hex,
  recipient: Address,
  attestationData: Hex,
  options: {
    expirationTime?: bigint;
    revocable?: boolean;
    refUID?: Hex;
    easAddress?: Address;
  },
): Promise<AttestResult> {
  const easAddress = options.easAddress ?? PREDEPLOYS.EAS;

  const data = encodeFunctionData({
    abi: easAbi,
    functionName: 'attest',
    args: [{
      schema: schemaUid,
      data: {
        recipient,
        expirationTime: options.expirationTime ?? 0n,
        revocable: options.revocable ?? true,
        refUID: options.refUID ?? zeroHash,
        data: attestationData,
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
      const reverted = revertedCall(result, 'Attestation', 'Attestation transaction reverted on-chain.');
      throw new GIWAError({
        code: GIWAErrorCode.DOJANG_ATTEST_FAILED,
        message: reverted.message,
        details: reverted.details,
      });
    }
    return { hash, receipt, ...(result.userOpHash && { userOpHash: result.userOpHash }) };
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_ATTEST_FAILED,
      message: error instanceof BaseError
        ? `Attestation failed: ${error.shortMessage}`
        : 'Failed to submit attestation.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}

/**
 * Issue an address verification attestation via EAS.
 *
 * Resolves schema UID at runtime via SchemaBook, then sends EAS.attest()
 * with empty attestation data (address verification has no extra data).
 */
export async function attestVerifiedAddress(
  client: GIWAClient,
  params: AttestVerifiedAddressParams,
): Promise<AttestResult> {
  await assertSignerIsAttester(client, params.attesterId, params.dojangAttesterBookAddress);
  const schemaUid = await resolveSchemaUid(
    client, DOJANG_SCHEMA_IDS.ADDRESS_DOJANG, { schemaBookAddress: params.schemaBookAddress },
  );
  // Address attestation: empty data
  return executeAttest(client, schemaUid, params.address, '0x' as Hex, {
    expirationTime: params.expirationTime,
    revocable: params.revocable,
    easAddress: params.easAddress,
  });
}

/**
 * Issue a balance verification attestation via EAS.
 *
 * Resolves the BalanceRoot refUID from coinType/snapshotAt/attesterId via DojangScroll,
 * then encodes (amount, salt, proofs) as the attestation data.
 */
export async function attestVerifiedBalance(
  client: GIWAClient,
  params: AttestVerifiedBalanceParams,
): Promise<AttestResult> {
  const coinType = resolveCoinType(params.coinType);

  // Validate snapshotAt fits uint64 (consistent with getVerifiedBalance)
  if (params.snapshotAt < 0n || params.snapshotAt > UINT64_MAX) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_INVALID_PARAMS,
      message: `snapshotAt must be a uint64 value (0 to 2^64-1), got ${params.snapshotAt}`,
    });
  }

  const [schemaUid, balanceRootUid] = await Promise.all([
    resolveSchemaUid(client, DOJANG_SCHEMA_IDS.BALANCE_DOJANG, { schemaBookAddress: params.schemaBookAddress }),
    resolveBalanceRootUid(client, coinType, params.snapshotAt, params.attesterId, params.dojangScrollAddress),
  ]);

  // The resolver checks the proof against the root and the signer's permission,
  // not that the signer attested the root. A balance signed by another permitted
  // account is accepted, then indexed under that account — and DojangScroll
  // 0.5.1 refuses to read it (MismatchRootAttester): stop before sending.
  // (getAttestation fails as DOJANG_QUERY_FAILED itself.)
  const root = await getAttestation(client, { uid: balanceRootUid, easAddress: params.easAddress });
  // EAS answers an unknown UID with a zeroed record — its attester is the zero
  // address, which is no answer about who attested the root.
  if (root.uid === zeroHash) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message:
        `EAS has no attestation ${balanceRootUid}, the balance root DojangScroll returned for this ` +
        'coinType and snapshot. Check that DojangScroll and EAS are the same deployment — an overridden ' +
        'dojangScrollAddress or easAddress (the other one then the default) can point at different ones. ' +
        'The chain may also have changed between the two reads: try again.',
      details: { balanceRootUid },
    });
  }
  if (root.attester.toLowerCase() !== client.address.toLowerCase()) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_INVALID_PARAMS,
      message:
        `The balance root ${balanceRootUid} was attested by ${root.attester}, but this client signs as ` +
        `${client.address}. A balance it attests would be indexed under ${client.address} and could not be ` +
        'read against this root. Sign with the root\'s attester, or use the attester ID whose root you mean.',
      details: { balanceRootUid, rootAttester: root.attester, signer: client.address },
    });
  }

  // The id's current address too, not only the root's attester: after the id is
  // registered to another address, an old root by the previous one still matches
  // the previous signer — and DojangScroll reads the balance under the id's
  // current address (MismatchRootAttester). In the Book that Scroll reads.
  const book = await scrollAttesterBook(client, params.dojangScrollAddress, params.dojangAttesterBookAddress);
  await assertSignerIsAttester(client, params.attesterId, book);

  // Balance attestation data: abi.encode(uint256 amount, bytes32 salt, bytes32[] proofs)
  const attestationData = encodeAbiParameters(
    parseAbiParameters('uint256 amount, bytes32 salt, bytes32[] proofs'),
    [params.amount, params.salt, params.proofs],
  );
  return executeAttest(client, schemaUid, params.address, attestationData, {
    expirationTime: params.expirationTime,
    revocable: params.revocable,
    refUID: balanceRootUid,
    easAddress: params.easAddress,
  });
}

/**
 * Issue a code verification attestation via EAS.
 *
 * Canonicalizes the domain and encodes (codeHash, domain) as the attestation data.
 * If no recipient address is provided, uses client.address.
 */
export async function attestVerifiedCode(
  client: GIWAClient,
  params: AttestVerifiedCodeParams,
): Promise<AttestResult> {
  const recipient = params.address ?? client.address;
  if (!recipient) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_INVALID_PARAMS,
      message: 'No recipient address: provide params.address or use a client with an address.',
    });
  }

  await assertSignerIsAttester(client, params.attesterId, params.dojangAttesterBookAddress);
  const schemaUid = await resolveSchemaUid(
    client, DOJANG_SCHEMA_IDS.VERIFY_CODE_DOJANG, { schemaBookAddress: params.schemaBookAddress },
  );
  // Canonicalize domain per VerifyCodeSpec
  const canonicalDomain = canonicalizeDomain(params.domain);
  // VerifyCode attestation data: abi.encode(bytes32 codeHash, string domain)
  const attestationData = encodeAbiParameters(
    parseAbiParameters('bytes32 codeHash, string domain'),
    [params.codeHash, canonicalDomain],
  );
  return executeAttest(client, schemaUid, recipient, attestationData, {
    expirationTime: params.expirationTime,
    revocable: params.revocable,
    easAddress: params.easAddress,
  });
}
