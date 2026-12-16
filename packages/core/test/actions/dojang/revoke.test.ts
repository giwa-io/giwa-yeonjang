import { describe, it, expect, vi, afterEach } from 'vitest';
import { encodeFunctionData, BaseError, zeroHash } from 'viem';
import type { Hash, Hex } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { createMockGIWAClient } from '../../helpers/mock-transport';
import { PREDEPLOYS, DOJANG_SCHEMA_IDS } from '../../../src/actions/dojang/constants';
import { easAbi, schemaBookAbi } from '../../../src/actions/dojang/abi';
import * as execute from '../../../src/actions/execute';
import { revokeVerifiedAddress } from '../../../src/actions/dojang/revoke';

const MOCK_SCHEMA_UID = ('0x' + 'ab'.repeat(32)) as Hex;
const MOCK_TX_HASH = ('0x' + 'ff'.repeat(32)) as Hash;
const MOCK_RECEIPT = { status: 'success' } as never;
const TARGET_UID = ('0x' + '12'.repeat(32)) as Hex;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;

/**
 * Build a revocable attestation record whose attester matches the client so
 * preflightRevocable passes. Override fields per test to exercise each branch.
 */
function attestationFor(client: ReturnType<typeof createMockGIWAClient>, overrides: Record<string, unknown> = {}) {
  return {
    uid: TARGET_UID,
    schema: MOCK_SCHEMA_UID,
    time: 1700000000n,
    expirationTime: 0n,
    revocationTime: 0n,
    refUID: zeroHash,
    recipient: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    attester: client.address,
    revocable: true,
    data: '0x' as Hex,
    ...overrides,
  };
}

/**
 * Mock readContract so the two distinct reads in revoke resolve correctly:
 * - SchemaBook.getSchemaUid → schema UID
 * - EAS.getAttestation → the attestation record (from `attestation`)
 */
function mockReads(
  client: ReturnType<typeof createMockGIWAClient>,
  opts: { schemaUid?: Hex; attestation?: Record<string, unknown> } = {},
) {
  const schemaUid = opts.schemaUid ?? MOCK_SCHEMA_UID;
  const attestation = opts.attestation ?? attestationFor(client);
  return vi.spyOn(client.publicClient, 'readContract').mockImplementation((async (args: { functionName: string }) => {
    if (args.functionName === 'getSchemaUid') return schemaUid;
    if (args.functionName === 'getAttestation') return attestation;
    throw new Error(`unexpected readContract: ${args.functionName}`);
  }) as never);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('revokeVerifiedAddress', () => {
  it('should resolve schema UID via SchemaBook.getSchemaUid with ADDRESS_DOJANG', async () => {
    const client = createMockGIWAClient();
    const readSpy = mockReads(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await revokeVerifiedAddress(client, { uid: TARGET_UID });

    expect(readSpy).toHaveBeenCalledWith(expect.objectContaining({
      abi: schemaBookAbi,
      functionName: 'getSchemaUid',
      args: [DOJANG_SCHEMA_IDS.ADDRESS_DOJANG],
    }));
  });

  it('should call executeCall with EAS address and encoded revoke calldata', async () => {
    const client = createMockGIWAClient();
    mockReads(client);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await revokeVerifiedAddress(client, { uid: TARGET_UID });

    expect(executeSpy).toHaveBeenCalledWith(client, expect.objectContaining({
      to: PREDEPLOYS.EAS,
      value: 0n,
    }));
    const callArgs = executeSpy.mock.calls[0][1];
    const expected = encodeFunctionData({
      abi: easAbi,
      functionName: 'revoke',
      args: [{ schema: MOCK_SCHEMA_UID, data: { uid: TARGET_UID, value: 0n } }],
    });
    expect(callArgs.data).toBe(expected);
  });

  it('should return { hash, receipt } from executeCall result', async () => {
    const client = createMockGIWAClient();
    mockReads(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    const result = await revokeVerifiedAddress(client, { uid: TARGET_UID });
    expect(result).toEqual({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
  });

  it("keeps a smart-account call's userOpHash", async () => {
    const client = createMockGIWAClient();
    mockReads(client);
    const userOpHash = ('0x' + '9a'.repeat(32)) as Hex;
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT, userOpHash });

    const result = await revokeVerifiedAddress(client, { uid: TARGET_UID });
    expect(result).toEqual({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT, userOpHash });
  });

  it('should use provided easAddress override', async () => {
    const client = createMockGIWAClient();
    mockReads(client);
    const customEAS = '0x1111111111111111111111111111111111111111' as `0x${string}`;
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await revokeVerifiedAddress(client, { uid: TARGET_UID, easAddress: customEAS });

    expect(executeSpy).toHaveBeenCalledWith(client, expect.objectContaining({ to: customEAS }));
  });

  it('should throw DOJANG_REVOKE_FAILED when executeCall rejects', async () => {
    const client = createMockGIWAClient();
    mockReads(client);
    vi.spyOn(execute, 'executeCall').mockRejectedValue(new Error('network error'));

    await expect(revokeVerifiedAddress(client, { uid: TARGET_UID }))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_REVOKE_FAILED });
  });

  it('should include BaseError.shortMessage when viem BaseError is thrown', async () => {
    const client = createMockGIWAClient();
    mockReads(client);
    const baseError = new BaseError('Execution reverted', { name: 'ContractFunctionExecutionError' });
    vi.spyOn(execute, 'executeCall').mockRejectedValue(baseError);

    try {
      await revokeVerifiedAddress(client, { uid: TARGET_UID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_REVOKE_FAILED);
      expect((error as GIWAError).message).toContain('Revocation failed:');
      expect((error as GIWAError).cause).toBe(baseError);
    }
  });

  it('should throw DOJANG_REVOKE_FAILED when receipt is reverted', async () => {
    const client = createMockGIWAClient();
    mockReads(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({
      hash: MOCK_TX_HASH,
      receipt: { status: 'reverted' } as never,
    });

    try {
      await revokeVerifiedAddress(client, { uid: TARGET_UID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_REVOKE_FAILED);
      expect((error as GIWAError).message).toContain('reverted on-chain');
    }
  });

  // ── Schema resolution failures (DOJANG_QUERY_FAILED — read stage) ──

  it('should throw DOJANG_ADDRESS_NOT_FOUND when SchemaBook address is missing', async () => {
    const client = createMockGIWAClient();
    const unknownChain = { ...client.chain, id: 99999, name: 'unknown' };
    (client as { chain: typeof unknownChain }).chain = unknownChain;

    await expect(revokeVerifiedAddress(client, { uid: TARGET_UID }))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND });
  });

  it('should throw DOJANG_QUERY_FAILED when SchemaBook returns zeroHash (schema not registered)', async () => {
    const client = createMockGIWAClient();
    vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(zeroHash);

    try {
      await revokeVerifiedAddress(client, { uid: TARGET_UID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
      expect((error as GIWAError).message).toContain('Schema not registered');
    }
  });

  it('should wrap a viem BaseError from schema resolution as DOJANG_QUERY_FAILED', async () => {
    const client = createMockGIWAClient();
    const baseError = new BaseError('call reverted', { name: 'ContractFunctionExecutionError' });
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(baseError);

    try {
      await revokeVerifiedAddress(client, { uid: TARGET_UID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
      expect((error as GIWAError).message).toContain('Schema resolution failed:');
      expect((error as GIWAError).cause).toBe(baseError);
    }
  });

  it('should wrap a generic Error from schema resolution as DOJANG_QUERY_FAILED', async () => {
    const client = createMockGIWAClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(new Error('RPC down'));

    await expect(revokeVerifiedAddress(client, { uid: TARGET_UID }))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_QUERY_FAILED });
  });

  // ── Preflight checks (getAttestation before revoke) ──

  it('should throw DOJANG_REVOKE_FAILED when the attestation does not exist (uid === zeroHash)', async () => {
    const client = createMockGIWAClient();
    mockReads(client, {
      attestation: attestationFor(client, { uid: zeroHash }),
    });
    const executeSpy = vi.spyOn(execute, 'executeCall');

    try {
      await revokeVerifiedAddress(client, { uid: TARGET_UID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_REVOKE_FAILED);
      expect((error as GIWAError).message).toContain('not found');
    }
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('should NOT treat a valid attestation with a zero-address recipient as not-found', async () => {
    const client = createMockGIWAClient();
    // Valid uid, but recipient is the zero address — must still be revocable.
    mockReads(client, { attestation: attestationFor(client, { recipient: ZERO_ADDRESS }) });
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    const result = await revokeVerifiedAddress(client, { uid: TARGET_UID });

    expect(result).toEqual({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
    expect(executeSpy).toHaveBeenCalled();
  });

  it('should throw DOJANG_REVOKE_FAILED when the attestation is already revoked', async () => {
    const client = createMockGIWAClient();
    mockReads(client, { attestation: attestationFor(client, { revocationTime: 1700000500n }) });

    try {
      await revokeVerifiedAddress(client, { uid: TARGET_UID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_REVOKE_FAILED);
      expect((error as GIWAError).message).toContain('already revoked');
    }
  });

  it('should throw DOJANG_REVOKE_FAILED when the attestation is not revocable', async () => {
    const client = createMockGIWAClient();
    mockReads(client, { attestation: attestationFor(client, { revocable: false }) });

    try {
      await revokeVerifiedAddress(client, { uid: TARGET_UID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_REVOKE_FAILED);
      expect((error as GIWAError).message).toContain('not revocable');
    }
  });

  it('should throw DOJANG_REVOKE_FAILED when the caller is not the original attester', async () => {
    const client = createMockGIWAClient();
    mockReads(client, {
      attestation: attestationFor(client, {
        attester: '0x000000000000000000000000000000000000dEaD',
      }),
    });
    const executeSpy = vi.spyOn(execute, 'executeCall');

    try {
      await revokeVerifiedAddress(client, { uid: TARGET_UID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_REVOKE_FAILED);
      expect((error as GIWAError).message).toContain('original attester');
    }
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('should throw DOJANG_REVOKE_FAILED when the UID belongs to a different schema', async () => {
    const client = createMockGIWAClient();
    const otherSchema = ('0x' + 'cd'.repeat(32)) as Hex;
    mockReads(client, { attestation: attestationFor(client, { schema: otherSchema }) });
    const executeSpy = vi.spyOn(execute, 'executeCall');

    try {
      await revokeVerifiedAddress(client, { uid: TARGET_UID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_REVOKE_FAILED);
      expect((error as GIWAError).message).toContain('schema mismatch');
    }
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('should propagate DOJANG_QUERY_FAILED and skip executeCall when preflight getAttestation read fails', async () => {
    const client = createMockGIWAClient();
    // getSchemaUid resolves, but getAttestation (preflight read) fails.
    vi.spyOn(client.publicClient, 'readContract').mockImplementation((async (args: { functionName: string }) => {
      if (args.functionName === 'getSchemaUid') return MOCK_SCHEMA_UID;
      if (args.functionName === 'getAttestation') throw new Error('RPC timeout');
      throw new Error(`unexpected readContract: ${args.functionName}`);
    }) as never);
    const executeSpy = vi.spyOn(execute, 'executeCall');

    await expect(revokeVerifiedAddress(client, { uid: TARGET_UID }))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_QUERY_FAILED });
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('should apply easAddress override to the preflight getAttestation read', async () => {
    const client = createMockGIWAClient();
    const customEAS = '0x1111111111111111111111111111111111111111' as `0x${string}`;
    const readSpy = mockReads(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await revokeVerifiedAddress(client, { uid: TARGET_UID, easAddress: customEAS });

    expect(readSpy).toHaveBeenCalledWith(expect.objectContaining({
      address: customEAS,
      functionName: 'getAttestation',
      args: [TARGET_UID],
    }));
  });

  it('should apply schemaBookAddress override to the SchemaBook.getSchemaUid read', async () => {
    const client = createMockGIWAClient();
    const customBook = '0x2222222222222222222222222222222222222222' as `0x${string}`;
    const readSpy = mockReads(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await revokeVerifiedAddress(client, { uid: TARGET_UID, schemaBookAddress: customBook });

    expect(readSpy).toHaveBeenCalledWith(expect.objectContaining({
      address: customBook,
      functionName: 'getSchemaUid',
    }));
  });
});
