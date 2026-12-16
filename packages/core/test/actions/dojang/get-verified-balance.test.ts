import { describe, it, expect, vi, afterEach } from 'vitest';
import { encodeErrorResult } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { getVerifiedBalance } from '../../../src/actions/dojang/get-verified-balance';
import { createMockReadClient } from '../../helpers/mock-transport';
import { dojangScrollAbi } from '../../../src/actions/dojang/abi';

const ADDR = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const ATTESTER_ID = ('0x' + 'aa'.repeat(32)) as `0x${string}`;
const SNAPSHOT_AT = 1700000000n;

afterEach(() => { vi.restoreAllMocks(); });

describe('getVerifiedBalance', () => {
  it('should return bigint balance when coinType is raw bigint', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(1000000000000000000n);

    const result = await getVerifiedBalance(client, {
      address: ADDR,
      coinType: 60n,
      snapshotAt: SNAPSHOT_AT,
      attesterId: ATTESTER_ID,
    });

    expect(result).toBe(1000000000000000000n);
  });

  it('should return bigint balance when coinType is string ticker (auto-encodes)', async () => {
    const client = createMockReadClient();
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(5000n);

    await getVerifiedBalance(client, {
      address: ADDR,
      coinType: 'ETH',
      snapshotAt: SNAPSHOT_AT,
      attesterId: ATTESTER_ID,
    });

    // Verify coinType was encoded (not the raw string)
    const callArgs = spy.mock.calls[0][0] as { args: unknown[] };
    const coinTypeArg = callArgs.args[1];
    expect(typeof coinTypeArg).toBe('bigint');
    // 'ETH' encodes to a specific uint256 via toCoinType
    expect(coinTypeArg).toBeGreaterThan(0n);
  });

  it('should throw DOJANG_INVALID_PARAMS when snapshotAt exceeds uint64', async () => {
    const client = createMockReadClient();

    try {
      await getVerifiedBalance(client, {
        address: ADDR,
        coinType: 60n,
        snapshotAt: 18446744073709551616n, // uint64 max + 1
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_INVALID_PARAMS);
    }
  });

  it('should throw DOJANG_INVALID_PARAMS when snapshotAt is negative', async () => {
    const client = createMockReadClient();

    try {
      await getVerifiedBalance(client, {
        address: ADDR,
        coinType: 60n,
        snapshotAt: -1n,
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_INVALID_PARAMS);
    }
  });

  it('should throw DOJANG_QUERY_FAILED on readContract error', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(new Error('RPC failure'));

    try {
      await getVerifiedBalance(client, {
        address: ADDR,
        coinType: 60n,
        snapshotAt: SNAPSHOT_AT,
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
    }
  });

  it('should throw DOJANG_ADDRESS_NOT_FOUND when chain has no addresses', async () => {
    const client = createMockReadClient();
    (client as { chain: typeof client.chain }).chain = { id: 999999, name: 'unknown', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [] } } } as typeof client.chain;

    try {
      await getVerifiedBalance(client, {
        address: ADDR,
        coinType: 60n,
        snapshotAt: SNAPSHOT_AT,
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND);
    }
  });
});

// ── DojangScroll reverts decoded into actionable messages ─────────────────
//
// Goes through the real readContract → decode path with the revert data a node
// returns, rather than stubbing readContract, so the ABI addition is exercised.
describe('getVerifiedBalance — revert messages', () => {
  const ACTUAL = '0x4097bF3Cb731AEB3E501b910B33B2aF9Fa68E388';
  const EXPECTED = '0x09B170CA2A006081042992bCE7379B85a02149C6';

  function revertingClient(data: `0x${string}`) {
    return createMockReadClient({
      eth_call: () => {
        throw Object.assign(new Error('execution reverted'), { code: 3, data });
      },
    });
  }

  async function messageFor(data: `0x${string}`) {
    try {
      await getVerifiedBalance(revertingClient(data), {
        address: ADDR, coinType: 60n, snapshotAt: SNAPSHOT_AT, attesterId: ATTESTER_ID,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
      return (error as GIWAError).message;
    }
    throw new Error('expected a revert');
  }

  it('explains MismatchRootAttester (DojangScroll 0.5.1, not in the published ABI)', async () => {
    // Fixed bytes, not encoded with the local ABI under test: if that entry were
    // dropped or its signature changed, encoder and decoder would change together
    // and the test would still pass. Selector 0xfcfa8c86 is
    // MismatchRootAttester(address actual, address expected) as declared in the
    // verified DojangScroll 0.5.1 implementation on GIWA Sepolia
    // (0x33aEe288907a684DbFc9Dd4Fb1603Fe3E7BdAbBd), followed by ACTUAL and EXPECTED.
    const data = ('0xfcfa8c86'
      + '0000000000000000000000004097bf3cb731aeb3e501b910b33b2af9fa68e388'
      + '00000000000000000000000009b170ca2a006081042992bce7379b85a02149c6') as `0x${string}`;
    const message = await messageFor(data);
    expect(message).toContain(`attested by ${ACTUAL}`);
    expect(message).toContain(`requested attester (${EXPECTED})`);
  });

  it('explains ZeroUid — what an unissued balance returns on GIWA Sepolia (0x6e7910da, observed)', async () => {
    // Fixed bytes: the selector of ZeroUid(), as the deployed DojangScroll 0.5.1
    // returns it for an address with no balance attestation. No arguments, and it
    // can come from the referenced root too: the message says no more.
    const message = await messageFor('0x6e7910da');
    expect(message).toContain(`No verified balance for ${ADDR} (coinType 60, snapshot ${SNAPSHOT_AT})`);
    expect(message).toContain('or no balance root for it');
  });

  it('explains ExpiredAttestation and RevokedAttestation (the verifier, fixed bytes)', async () => {
    const uid = 'ab'.repeat(32);
    // ExpiredAttestation(bytes32 uid, uint256 expirationTime = 1000)
    expect(await messageFor(('0x8a1b950b' + uid + (1000).toString(16).padStart(64, '0')) as `0x${string}`))
      .toContain(`Attestation 0x${uid} expired (expiration time 1000)`);
    // RevokedAttestation(bytes32 uid, uint256 revocationTime = 2000)
    expect(await messageFor(('0x0b64def1' + uid + (2000).toString(16).padStart(64, '0')) as `0x${string}`))
      .toContain(`Attestation 0x${uid} was revoked (revocation time 2000)`);
  });

  it('explains NotVerifiedBalance', async () => {
    const data = encodeErrorResult({ abi: dojangScrollAbi, errorName: 'NotVerifiedBalance', args: [ADDR, 60n, SNAPSHOT_AT] });
    expect(await messageFor(data)).toContain(`No verified balance for ${ADDR} (coinType 60, snapshot ${SNAPSHOT_AT})`);
  });

  it('explains BalanceRootNotFound', async () => {
    const data = encodeErrorResult({ abi: dojangScrollAbi, errorName: 'BalanceRootNotFound', args: [60n, SNAPSHOT_AT] });
    expect(await messageFor(data)).toContain(`No balance root for coinType 60 at snapshot ${SNAPSHOT_AT}`);
  });

  it('falls back to the viem summary for errors it does not know', async () => {
    const message = await messageFor('0xdeadbeef');
    expect(message).toMatch(/^Balance query failed: /);
    expect(message).not.toContain('balance root');
  });
});
