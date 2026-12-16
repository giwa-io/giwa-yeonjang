import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Address, Hex } from 'viem';
import { BaseError } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { isVerifiedAddress } from '../../../src/actions/dojang/is-verified-address';
import { getVerifiedAddressAttestationUid } from '../../../src/actions/dojang/get-verified-address-uid';
import { getVerifiedBalance } from '../../../src/actions/dojang/get-verified-balance';
import { isVerifiedCode } from '../../../src/actions/dojang/is-verified-code';
import { listAttestations } from '../../../src/actions/dojang/list-attestations';
import { attestVerifiedBalance, attestVerifiedCode } from '../../../src/actions/dojang/attest';
import { toTicker } from '../../../src/actions/dojang/coin-type';
import { createMockReadClient, createMockGIWAClient } from '../../helpers/mock-transport';
import * as execute from '../../../src/actions/execute';

const ADDR = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Address;
const ATTESTER_ID = ('0x' + 'aa'.repeat(32)) as Hex;

afterEach(() => { vi.restoreAllMocks(); });

/**
 * Supplementary tests to cover non-BaseError and non-Error throw branches
 * in all dojang read/write actions.
 */
describe('dojang branch coverage — non-Error throws', () => {
  it('isVerifiedAddress: non-Error throw → generic message, cause undefined', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue('string error');
    try {
      await isVerifiedAddress(client, { address: ADDR, attesterId: ATTESTER_ID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).message).toBe('Failed to query address verification status.');
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });

  it('getVerifiedAddressAttestationUid: non-Error throw → generic message', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(42);
    try {
      await getVerifiedAddressAttestationUid(client, { address: ADDR, attesterId: ATTESTER_ID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).message).toBe('Failed to query address attestation UID.');
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });

  it('getVerifiedBalance: non-Error throw → generic message', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(null);
    try {
      await getVerifiedBalance(client, {
        address: ADDR,
        coinType: 60n,
        snapshotAt: 1700000000n,
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).message).toBe('Failed to query verified balance.');
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });

  it('isVerifiedCode: non-Error throw → generic message', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(undefined);
    try {
      await isVerifiedCode(client, {
        codeHash: ('0x' + 'cc'.repeat(32)) as Hex,
        domain: 'test.com',
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).message).toBe('Failed to query code verification status.');
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });

  it('listAttestations: non-Error throw → generic message', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue({ weird: 'object' });
    try {
      await listAttestations(client, {
        schemaUid: ('0x' + 'dd'.repeat(32)) as Hex,
        attester: ADDR,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).message).toBe('Failed to list attestations.');
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });
});

describe('dojang branch coverage — attest.ts guards', () => {
  it('attestVerifiedBalance: throws DOJANG_ADDRESS_NOT_FOUND when DojangScroll address missing for BalanceRoot lookup', async () => {
    const client = createMockGIWAClient();
    // SchemaBook resolves fine
    vi.spyOn(client.publicClient, 'readContract')
      .mockResolvedValueOnce(('0x' + 'ab'.repeat(32)) as Hex) // schema UID
      .mockRejectedValueOnce(new Error('fail'));  // BalanceRoot lookup

    // A chain without Dojang addresses, so the BalanceRoot lookup finds no address.
    const client2 = createMockGIWAClient();
    const unknownChain = { ...client2.chain, id: 99999, name: 'unknown' };
    (client2 as { chain: typeof unknownChain }).chain = unknownChain;

    try {
      await attestVerifiedBalance(client2, {
        address: ADDR,
        coinType: 'ETH',
        snapshotAt: 1700000000n,
        amount: 1000n,
        salt: ('0x' + '00'.repeat(32)) as Hex,
        proofs: [],
        attesterId: ATTESTER_ID,
        schemaBookAddress: '0x1111111111111111111111111111111111111111' as Address,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND);
    }
  });

  it('attestVerifiedBalance: throws DOJANG_QUERY_FAILED when BalanceRoot readContract fails with non-Error', async () => {
    const client = createMockGIWAClient();
    vi.spyOn(client.publicClient, 'readContract')
      .mockResolvedValueOnce(('0x' + 'ab'.repeat(32)) as Hex) // schema UID (resolveSchemaUid)
      .mockRejectedValueOnce('string error'); // resolveBalanceRootUid — non-Error throw

    vi.spyOn(execute, 'executeCall').mockResolvedValue({ hash: ('0x' + 'ff'.repeat(32)) as `0x${string}`, receipt: { status: 'success' } as never });

    try {
      await attestVerifiedBalance(client, {
        address: ADDR,
        coinType: 'ETH',
        snapshotAt: 1700000000n,
        amount: 1000n,
        salt: ('0x' + '00'.repeat(32)) as Hex,
        proofs: [],
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
      expect((error as GIWAError).message).toBe('Failed to resolve BalanceRoot attestation UID.');
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });

  it('attestVerifiedBalance: throws DOJANG_QUERY_FAILED when BalanceRoot readContract fails with BaseError', async () => {
    const client = createMockGIWAClient();
    const baseErr = new BaseError('BalanceRoot not found', { name: 'ContractFunctionExecutionError' });
    vi.spyOn(client.publicClient, 'readContract')
      .mockResolvedValueOnce(('0x' + 'ab'.repeat(32)) as Hex) // schema UID
      .mockRejectedValueOnce(baseErr); // resolveBalanceRootUid — BaseError

    try {
      await attestVerifiedBalance(client, {
        address: ADDR,
        coinType: 'ETH',
        snapshotAt: 1700000000n,
        amount: 1000n,
        salt: ('0x' + '00'.repeat(32)) as Hex,
        proofs: [],
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
      expect((error as GIWAError).message).toContain('BalanceRoot lookup failed');
      expect((error as GIWAError).cause).toBe(baseErr);
    }
  });

  it('attestVerifiedCode: throws DOJANG_INVALID_PARAMS when no recipient address available', async () => {
    const client = createMockGIWAClient();
    // Remove client.address to trigger the guard
    (client as { address: Address | undefined }).address = undefined;

    try {
      await attestVerifiedCode(client, {
        codeHash: ('0x' + 'aa'.repeat(32)) as Hex,
        domain: 'example.com',
        attesterId: ATTESTER_ID,
        schemaBookAddress: '0x1111111111111111111111111111111111111111' as Address,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_INVALID_PARAMS);
      expect((error as GIWAError).message).toContain('No recipient address');
    }
  });
});

describe('dojang branch coverage — coin-type.ts edge cases', () => {
  it('toTicker: excess bytes (payload beyond length) → DOJANG_INVALID_COIN_TYPE', () => {
    // Construct a coinType where length=1 but payload has bytes beyond position 0
    // length=1 in MSB, but payload has 0x41 at position 0 AND extra byte at position 1
    const badCoinType = (1n << 248n) | (0x41n) | (0x42n << 8n); // len=1 but 2 bytes of payload
    try {
      toTicker(badCoinType);
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe('DOJANG_INVALID_COIN_TYPE');
      expect((error as GIWAError).message).toContain('excess bytes');
    }
  });

  it('toTicker: invalid character in payload → DOJANG_INVALID_COIN_TYPE', () => {
    // length=1, payload = 0x20 (space, below valid range 0x21)
    const badCoinType = (1n << 248n) | 0x20n;
    try {
      toTicker(badCoinType);
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe('DOJANG_INVALID_COIN_TYPE');
      expect((error as GIWAError).message).toContain('character 0x20');
    }
  });
});
