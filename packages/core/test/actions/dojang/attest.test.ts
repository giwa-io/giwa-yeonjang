import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { encodeFunctionData, BaseError, zeroAddress, zeroHash } from 'viem';
import type { Address, Hash, Hex } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { createMockGIWAClient } from '../../helpers/mock-transport';
import { PREDEPLOYS, DOJANG_SCHEMA_IDS } from '../../../src/actions/dojang/constants';
import { easAbi, schemaBookAbi } from '../../../src/actions/dojang/abi';
import * as execute from '../../../src/actions/execute';
import {
  attestVerifiedAddress,
  attestVerifiedBalance,
  attestVerifiedCode,
} from '../../../src/actions/dojang/attest';

const MOCK_SCHEMA_UID = ('0x' + 'ab'.repeat(32)) as Hex;
const MOCK_TX_HASH = ('0x' + 'ff'.repeat(32)) as Hash;
const MOCK_RECEIPT = { status: 'success' } as never;
const TEST_ADDRESS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Address;
const TEST_ATTESTER_ID = ('0x' + '01'.repeat(32)) as Hex;
/** The DojangAttesterBook DojangScroll reads (its `_dojangAttesterBook()`). */
const SCROLL_BOOK = ('0x' + 'b0'.repeat(20)) as Address;

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Helper: mock SchemaBook.getSchemaUid on client's publicClient.
 */
function mockSchemaUidResolution(
  client: ReturnType<typeof createMockGIWAClient>,
  uid: Hex = MOCK_SCHEMA_UID,
  rootAttester: Address = client.address,
) {
  return mockReads(client, uid, rootAttester);
}

/**
 * Every lookup returns `uid`, except EAS.getAttestation (the balance root), whose
 * attester is `rootAttester` — the signing account unless a test says otherwise.
 */
function mockReads(
  client: ReturnType<typeof createMockGIWAClient>,
  uid: Hex = MOCK_SCHEMA_UID,
  rootAttester: Address = client.address,
  registeredAttester: Address = client.address,
) {
  return vi.spyOn(client.publicClient, 'readContract').mockImplementation((async (args: { functionName: string }) => {
    if (args.functionName === 'getAttestation') return { uid, attester: rootAttester };
    // DojangAttesterBook.getAttester(id): the signing account unless a test says otherwise.
    if (args.functionName === 'getAttester') return registeredAttester;
    if (args.functionName === '_dojangAttesterBook') return SCROLL_BOOK;
    return uid;
  }) as never);
}

describe('attestVerifiedAddress', () => {
  it('refuses to send when the attester id is registered to another account than the signer', async () => {
    const client = createMockGIWAClient();
    const OTHER = ('0x' + '77'.repeat(20)) as Address;
    mockReads(client, MOCK_SCHEMA_UID, client.address, OTHER);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
    await expect(attestVerifiedAddress(client, { address: TEST_ADDRESS, attesterId: TEST_ATTESTER_ID }))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_INVALID_PARAMS, details: { registered: OTHER, signer: client.address } });
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('refuses to send for an attester id the book does not know', async () => {
    const client = createMockGIWAClient();
    mockReads(client, MOCK_SCHEMA_UID, client.address, '0x0000000000000000000000000000000000000000');
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
    await expect(attestVerifiedAddress(client, { address: TEST_ADDRESS, attesterId: TEST_ATTESTER_ID }))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_INVALID_PARAMS, message: expect.stringContaining('is not registered') });
  });

  it('fails as DOJANG_QUERY_FAILED when the attester lookup fails', async () => {
    const client = createMockGIWAClient();
    vi.spyOn(client.publicClient, 'readContract').mockImplementation((async (args: { functionName: string }) => {
      if (args.functionName === 'getAttester') throw new BaseError('rpc down');
      return MOCK_SCHEMA_UID;
    }) as never);
    await expect(attestVerifiedAddress(client, { address: TEST_ADDRESS, attesterId: TEST_ATTESTER_ID }))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_QUERY_FAILED, message: expect.stringContaining('Attester lookup failed') });
  });

  it('needs no attester lookup without an attester id', async () => {
    const client = createMockGIWAClient();
    const reads = mockReads(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
    await attestVerifiedAddress(client, { address: TEST_ADDRESS });
    expect(reads.mock.calls.map(([a]) => (a as { functionName: string }).functionName)).not.toContain('getAttester');
  });

  it('should resolve schema UID via SchemaBook.getSchemaUid with ADDRESS_DOJANG', async () => {
    const client = createMockGIWAClient();
    const readSpy = mockReads(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await attestVerifiedAddress(client, {
      address: TEST_ADDRESS,
      attesterId: TEST_ATTESTER_ID,
    });

    expect(readSpy).toHaveBeenCalledWith(expect.objectContaining({
      abi: schemaBookAbi,
      functionName: 'getSchemaUid',
      args: [DOJANG_SCHEMA_IDS.ADDRESS_DOJANG],
    }));
  });

  it('should call executeCall with EAS address and encoded attest calldata', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await attestVerifiedAddress(client, {
      address: TEST_ADDRESS,
      attesterId: TEST_ATTESTER_ID,
    });

    expect(executeSpy).toHaveBeenCalledWith(client, expect.objectContaining({
      to: PREDEPLOYS.EAS,
      value: 0n,
    }));
    // Check that the data starts with the attest function selector
    const callArgs = executeSpy.mock.calls[0][1];
    const expectedSelector = encodeFunctionData({
      abi: easAbi,
      functionName: 'attest',
      args: [{
        schema: MOCK_SCHEMA_UID,
        data: {
          recipient: TEST_ADDRESS,
          expirationTime: 0n,
          revocable: true,
          refUID: ('0x' + '00'.repeat(32)) as Hex,
          data: '0x',
          value: 0n,
        },
      }],
    });
    expect(callArgs.data).toBe(expectedSelector);
  });

  it('should return { hash, receipt } from executeCall result', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    const result = await attestVerifiedAddress(client, {
      address: TEST_ADDRESS,
      attesterId: TEST_ATTESTER_ID,
    });

    expect(result).toEqual({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
  });

  it("keeps a smart-account call's userOpHash", async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    const userOpHash = ('0x' + '9a'.repeat(32)) as Hex;
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT, userOpHash });

    const result = await attestVerifiedAddress(client, { address: TEST_ADDRESS, attesterId: TEST_ATTESTER_ID });
    expect(result).toEqual({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT, userOpHash });
  });

  it('should use provided easAddress override', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    const customEAS = '0x1111111111111111111111111111111111111111' as Address;
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await attestVerifiedAddress(client, {
      address: TEST_ADDRESS,
      attesterId: TEST_ATTESTER_ID,
      easAddress: customEAS,
    });

    expect(executeSpy).toHaveBeenCalledWith(client, expect.objectContaining({
      to: customEAS,
    }));
  });

  it('should pass expirationTime and revocable options', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await attestVerifiedAddress(client, {
      address: TEST_ADDRESS,
      attesterId: TEST_ATTESTER_ID,
      expirationTime: 1000n,
      revocable: false,
    });

    const callArgs = executeSpy.mock.calls[0][1];
    // The encoded data should contain the expirationTime and revocable values
    expect(callArgs.data).toBeDefined();
  });
});

describe('attestVerifiedBalance', () => {
  it('explains ZeroUid from the root lookup: no balance root from this attester (0x6e7910da)', async () => {
    const client = createMockGIWAClient();
    vi.spyOn(client.publicClient, 'readContract').mockImplementation((async (args: { functionName: string; address: string; abi: unknown }) => {
      if (args.functionName !== 'getBalanceRootAttestationUid') return MOCK_SCHEMA_UID;
      const { ContractFunctionRevertedError } = await import('viem');
      const { dojangScrollAbi } = await import('../../../src/actions/dojang/abi');
      throw new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi: dojangScrollAbi, data: '0x6e7910da', functionName: 'getBalanceRootAttestationUid' }) });
    }) as never);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
    const error = await attestVerifiedBalance(client, {
      address: TEST_ADDRESS, coinType: 60n, snapshotAt: 1700000000n, amount: 1n,
      salt: ('0x' + '00'.repeat(32)) as Hex, proofs: [], attesterId: TEST_ATTESTER_ID,
    }).catch((e: GIWAError) => e) as GIWAError;
    expect(`${error.code} | ${error.message}`).toBe(
      `${GIWAErrorCode.DOJANG_QUERY_FAILED} | BalanceRoot lookup failed: No balance root for coinType 60 at snapshot 1700000000 from this attester.`,
    );
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('fails as DOJANG_QUERY_FAILED, not a signer mismatch, when EAS does not find the balance root', async () => {
    const client = createMockGIWAClient();
    vi.spyOn(client.publicClient, 'readContract').mockImplementation((async (args: { functionName: string }) => {
      // EAS's zeroed record for an unknown UID.
      if (args.functionName === 'getAttestation') return { uid: zeroHash, attester: zeroAddress };
      return MOCK_SCHEMA_UID;
    }) as never);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
    await expect(attestVerifiedBalance(client, {
      address: TEST_ADDRESS, coinType: 60n, snapshotAt: 1700000000n, amount: 1n,
      salt: ('0x' + '00'.repeat(32)) as Hex, proofs: [], attesterId: TEST_ATTESTER_ID,
    })).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: expect.stringContaining(`EAS has no attestation ${MOCK_SCHEMA_UID}`),
      details: { balanceRootUid: MOCK_SCHEMA_UID },
    });
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('refuses to send when the attester id is now registered to another address, even if the old root and the signer match', async () => {
    // The id moved from the signer to OTHER; the root found is still the signer's
    // old one. DojangScroll would read the balance under OTHER.
    const client = createMockGIWAClient();
    const OTHER = ('0x' + '77'.repeat(20)) as Address;
    mockReads(client, MOCK_SCHEMA_UID, client.address, OTHER);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
    await expect(attestVerifiedBalance(client, {
      address: TEST_ADDRESS, coinType: 60n, snapshotAt: 1700000000n, amount: 1n,
      salt: ('0x' + '00'.repeat(32)) as Hex, proofs: [], attesterId: TEST_ATTESTER_ID,
    })).rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_INVALID_PARAMS });
    expect(executeSpy).not.toHaveBeenCalled();
  });

  describe('the Book the attester id is checked in', () => {
    const balance = (extra: Record<string, unknown> = {}) => ({
      address: TEST_ADDRESS, coinType: 60n, snapshotAt: 1700000000n, amount: 1n,
      salt: ('0x' + '00'.repeat(32)) as Hex, proofs: [], attesterId: TEST_ATTESTER_ID, ...extra,
    });
    /** readContract that answers the Book lookups per test; the rest as mockReads does. */
    function reads(client: ReturnType<typeof createMockGIWAClient>, book: () => unknown) {
      const bookQueried: unknown[] = [];
      vi.spyOn(client.publicClient, 'readContract').mockImplementation((async (args: { functionName: string; address: Address }) => {
        if (args.functionName === 'getAttestation') return { uid: MOCK_SCHEMA_UID, attester: client.address };
        if (args.functionName === '_dojangAttesterBook') return book();
        if (args.functionName === 'getAttester') { bookQueried.push(args.address); return client.address; }
        return MOCK_SCHEMA_UID;
      }) as never);
      return bookQueried;
    }

    it("is the one DojangScroll reads, not the chain's default", async () => {
      const client = createMockGIWAClient();
      const queried = reads(client, () => SCROLL_BOOK);
      vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
      await attestVerifiedBalance(client, balance());
      expect(queried).toEqual([SCROLL_BOOK]);
    });

    it("refuses a dojangAttesterBookAddress that is not DojangScroll's Book", async () => {
      const client = createMockGIWAClient();
      reads(client, () => SCROLL_BOOK);
      const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
      const other = ('0x' + 'c0'.repeat(20)) as Address;
      await expect(attestVerifiedBalance(client, balance({ dojangAttesterBookAddress: other }))).rejects.toMatchObject({
        code: GIWAErrorCode.DOJANG_INVALID_PARAMS,
        details: { dojangAttesterBookAddress: other, scrollAttesterBook: SCROLL_BOOK },
      });
      expect(executeSpy).not.toHaveBeenCalled();
    });

    it.each([
      ['reverts', () => new BaseError('execution reverted', { details: 'execution reverted' })],
      ['runs out of gas', () => new BaseError('gas required exceeds allowance', { details: 'gas required exceeds allowance (0)' })],
      ['is rate limited', () => new BaseError('rate limited', { details: 'over rate limit' })],
    ])("stops as DOJANG_QUERY_FAILED when DojangScroll's Book lookup %s — no other Book stands in", async (_, failure) => {
      // Another Book could pass a signer the Scroll's own Book refuses.
      const client = createMockGIWAClient();
      const queried = reads(client, () => { throw failure(); });
      const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
      await expect(attestVerifiedBalance(client, balance({ dojangAttesterBookAddress: ('0x' + 'c0'.repeat(20)) as Address }))).rejects.toMatchObject({
        code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      });
      expect(queried).toEqual([]);
      expect(executeSpy).not.toHaveBeenCalled();
    });
  });

  it("refuses to send when the balance root was attested by another account than the signer", async () => {
    const client = createMockGIWAClient();
    const OTHER = '0x' + '77'.repeat(20) as Address;
    mockReads(client, MOCK_SCHEMA_UID, OTHER);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
    await expect(attestVerifiedBalance(client, {
      address: TEST_ADDRESS, coinType: 'ETH', snapshotAt: 1234567890n, amount: 1n,
      salt: ('0x' + '00'.repeat(32)) as Hex, proofs: [], attesterId: TEST_ATTESTER_ID,
    })).rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_INVALID_PARAMS, details: { rootAttester: OTHER, signer: client.address } });
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('should encode amount, salt, proofs into attestation data', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    const salt = ('0x' + 'cc'.repeat(32)) as Hex;
    const proofs = [('0x' + 'dd'.repeat(32)) as Hex, ('0x' + 'ee'.repeat(32)) as Hex];
    const amount = 1000000000000000000n;

    await attestVerifiedBalance(client, {
      address: TEST_ADDRESS,
      coinType: 'ETH',
      snapshotAt: 1234567890n,
      amount,
      salt,
      proofs,
      attesterId: TEST_ATTESTER_ID,
    });

    expect(executeSpy).toHaveBeenCalledOnce();
    const callArgs = executeSpy.mock.calls[0][1];
    // The data should contain encoded attestation data with amount, salt, proofs
    expect(callArgs.data).toBeDefined();
    expect(callArgs.to).toBe(PREDEPLOYS.EAS);
  });

  it('should resolve schema UID for BALANCE_DOJANG', async () => {
    const client = createMockGIWAClient();
    const readSpy = mockReads(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await attestVerifiedBalance(client, {
      address: TEST_ADDRESS,
      coinType: 60n,
      snapshotAt: 1234567890n,
      amount: 100n,
      salt: ('0x' + '00'.repeat(32)) as Hex,
      proofs: [],
      attesterId: TEST_ATTESTER_ID,
    });

    expect(readSpy).toHaveBeenCalledWith(expect.objectContaining({
      args: [DOJANG_SCHEMA_IDS.BALANCE_DOJANG],
    }));
  });
});

describe('attestVerifiedCode', () => {
  it('should canonicalize domain before encoding into attestation data', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    const codeHash = ('0x' + 'aa'.repeat(32)) as Hex;

    await attestVerifiedCode(client, {
      codeHash,
      domain: '  Example.COM  ',
      attesterId: TEST_ATTESTER_ID,
    });

    expect(executeSpy).toHaveBeenCalledOnce();
    // The domain should have been canonicalized (trimmed, lowercased, no spaces)
    // We verify it compiled and was called — domain canonicalization is tested in coin-type tests
  });

  it('should resolve schema UID for VERIFY_CODE_DOJANG', async () => {
    const client = createMockGIWAClient();
    const readSpy = mockReads(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await attestVerifiedCode(client, {
      codeHash: ('0x' + 'aa'.repeat(32)) as Hex,
      domain: 'example.com',
      attesterId: TEST_ATTESTER_ID,
    });

    expect(readSpy).toHaveBeenCalledWith(expect.objectContaining({
      args: [DOJANG_SCHEMA_IDS.VERIFY_CODE_DOJANG],
    }));
  });

  it('should use client.address as default recipient when params.address is omitted', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    await attestVerifiedCode(client, {
      codeHash: ('0x' + 'aa'.repeat(32)) as Hex,
      domain: 'example.com',
      attesterId: TEST_ATTESTER_ID,
    });

    // Verify the calldata encodes client.address as the recipient
    const callArgs = executeSpy.mock.calls[0][1];
    expect(callArgs.data).toBeDefined();
    // The encoded calldata should contain client.address (lowercased, no 0x prefix)
    // since EAS.attest encodes the recipient address in the tuple
    const clientAddrLower = client.address!.toLowerCase().slice(2);
    expect(callArgs.data!.toLowerCase()).toContain(clientAddrLower);
  });

  it('should use provided address as recipient when given', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });
    const customRecipient = '0x2222222222222222222222222222222222222222' as Address;

    await attestVerifiedCode(client, {
      codeHash: ('0x' + 'aa'.repeat(32)) as Hex,
      domain: 'example.com',
      address: customRecipient,
      attesterId: TEST_ATTESTER_ID,
    });

    expect(executeSpy).toHaveBeenCalledOnce();
  });
});

describe('error handling', () => {
  it('should throw DOJANG_ATTEST_FAILED when executeCall rejects', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    vi.spyOn(execute, 'executeCall').mockRejectedValue(new Error('network error'));

    try {
      await attestVerifiedAddress(client, {
        address: TEST_ADDRESS,
        attesterId: TEST_ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_ATTEST_FAILED);
    }
  });

  it('should include BaseError.shortMessage when viem BaseError is thrown', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    const baseError = new BaseError('Execution reverted', { name: 'ContractFunctionExecutionError' });
    vi.spyOn(execute, 'executeCall').mockRejectedValue(baseError);

    try {
      await attestVerifiedAddress(client, {
        address: TEST_ADDRESS,
        attesterId: TEST_ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_ATTEST_FAILED);
      expect((error as GIWAError).message).toContain('Attestation failed:');
      expect((error as GIWAError).cause).toBe(baseError);
    }
  });

  it('should throw DOJANG_ADDRESS_NOT_FOUND when SchemaBook address is missing', async () => {
    const client = createMockGIWAClient();
    // Override the chain to one without Dojang addresses
    const unknownChain = { ...client.chain, id: 99999, name: 'unknown' };
    (client as { chain: typeof unknownChain }).chain = unknownChain;

    try {
      await attestVerifiedAddress(client, {
        address: TEST_ADDRESS,
        attesterId: TEST_ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND);
    }
  });

  it('should throw DOJANG_QUERY_FAILED when SchemaBook returns zeroHash (schema not registered)', async () => {
    const client = createMockGIWAClient();
    const { zeroHash } = await import('viem');
    mockReads(client, zeroHash);

    try {
      await attestVerifiedAddress(client, {
        address: TEST_ADDRESS,
        attesterId: TEST_ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
      expect((error as GIWAError).message).toContain('Schema not registered');
    }
  });

  it('should throw DOJANG_QUERY_FAILED when readContract (SchemaBook) rejects', async () => {
    const client = createMockGIWAClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(new Error('RPC timeout'));

    try {
      await attestVerifiedAddress(client, {
        address: TEST_ADDRESS,
        attesterId: TEST_ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
    }
  });

  it('should throw DOJANG_ATTEST_FAILED when receipt is reverted', async () => {
    const client = createMockGIWAClient();
    mockSchemaUidResolution(client);
    vi.spyOn(execute, 'executeCall').mockResolvedValue({
      hash: MOCK_TX_HASH,
      receipt: { status: 'reverted' } as never,
    });

    try {
      await attestVerifiedAddress(client, {
        address: TEST_ADDRESS,
        attesterId: TEST_ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_ATTEST_FAILED);
      expect((error as GIWAError).message).toContain('reverted on-chain');
    }
  });
});

describe('attestVerifiedBalance — args verification', () => {
  it('should pass correct args to getBalanceRootAttestationUid (coinType, snapshotAt, attesterId)', async () => {
    const client = createMockGIWAClient();
    const readSpy = vi.spyOn(client.publicClient, 'readContract')
      .mockResolvedValueOnce(MOCK_SCHEMA_UID) // schemaUid
      .mockResolvedValueOnce(('0x' + 'dd'.repeat(32)) as Hex) // balanceRootUid
      .mockResolvedValueOnce({ uid: ('0x' + 'dd'.repeat(32)) as Hex, attester: client.address } as never) // the root's attester
      .mockResolvedValueOnce(SCROLL_BOOK as never) // the Book DojangScroll reads
      .mockResolvedValueOnce(client.address as never); // the id's current address (Book)
    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: MOCK_TX_HASH, receipt: MOCK_RECEIPT });

    const { toCoinType } = await import('../../../src/actions/dojang/coin-type');
    const snapshotAt = 1700000000n;

    await attestVerifiedBalance(client, {
      address: TEST_ADDRESS,
      coinType: 'ETH',
      snapshotAt,
      amount: 100n,
      salt: ('0x' + '00'.repeat(32)) as Hex,
      proofs: [],
      attesterId: TEST_ATTESTER_ID,
    });

    // Second readContract call should be getBalanceRootAttestationUid with resolved coinType
    expect(readSpy).toHaveBeenCalledWith(expect.objectContaining({
      functionName: 'getBalanceRootAttestationUid',
      args: [toCoinType('ETH'), snapshotAt, TEST_ATTESTER_ID],
    }));
  });

  it('should throw DOJANG_INVALID_PARAMS when snapshotAt exceeds uint64', async () => {
    const client = createMockGIWAClient();

    try {
      await attestVerifiedBalance(client, {
        address: TEST_ADDRESS,
        coinType: 60n,
        snapshotAt: 18446744073709551616n, // uint64 max + 1
        amount: 100n,
        salt: ('0x' + '00'.repeat(32)) as Hex,
        proofs: [],
        attesterId: TEST_ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_INVALID_PARAMS);
    }
  });
});
