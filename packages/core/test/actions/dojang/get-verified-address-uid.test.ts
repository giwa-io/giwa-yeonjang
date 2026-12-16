import { describe, it, expect, vi, afterEach } from 'vitest';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { getVerifiedAddressAttestationUid } from '../../../src/actions/dojang/get-verified-address-uid';
import { createMockReadClient } from '../../helpers/mock-transport';

const ADDR = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const ATTESTER_ID = ('0x' + 'aa'.repeat(32)) as `0x${string}`;
const MOCK_UID = ('0x' + 'bb'.repeat(32)) as `0x${string}`;

afterEach(() => { vi.restoreAllMocks(); });

describe('getVerifiedAddressAttestationUid', () => {
  it('should return bytes32 UID from readContract', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(MOCK_UID);

    const result = await getVerifiedAddressAttestationUid(client, {
      address: ADDR,
      attesterId: ATTESTER_ID,
    });

    expect(result).toBe(MOCK_UID);
  });

  it('should call readContract with correct functionName and args', async () => {
    const client = createMockReadClient();
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(MOCK_UID);

    await getVerifiedAddressAttestationUid(client, {
      address: ADDR,
      attesterId: ATTESTER_ID,
    });

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      functionName: 'getVerifiedAddressAttestationUid',
      args: [ADDR, ATTESTER_ID],
    }));
  });

  it('should throw DOJANG_QUERY_FAILED on readContract error', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(new Error('RPC failure'));

    try {
      await getVerifiedAddressAttestationUid(client, {
        address: ADDR,
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
    }
  });

  it("explains the contract's NotVerifiedAddress revert as DOJANG_QUERY_FAILED", async () => {
    // Through the real readContract → decode path with the revert data a node
    // returns. Fixed bytes, not encoded with the ABI under test: selector
    // 0xab9797df is NotVerifiedAddress(address) in @giwa-io/dojang-contracts'
    // DojangScroll ABI, followed by ADDR.
    const data = ('0xab9797df' + '00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8') as `0x${string}`;
    const client = createMockReadClient({
      eth_call: () => { throw Object.assign(new Error('execution reverted'), { code: 3, data }); },
    });
    await expect(getVerifiedAddressAttestationUid(client, { address: ADDR, attesterId: ATTESTER_ID })).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: `Attestation UID query failed: ${ADDR} has no verified-address Dojang.`,
    });
  });

  it("explains ZeroUid — what an address with no verified-address Dojang returns (0x6e7910da, observed)", async () => {
    const client = createMockReadClient({
      eth_call: () => { throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x6e7910da' }); },
    });
    await expect(getVerifiedAddressAttestationUid(client, { address: ADDR, attesterId: ATTESTER_ID })).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: `Attestation UID query failed: ${ADDR} has no verified-address Dojang from this attester.`,
    });
  });

  it('should throw DOJANG_ADDRESS_NOT_FOUND when chain has no addresses', async () => {
    const client = createMockReadClient();
    (client as { chain: typeof client.chain }).chain = { id: 999999, name: 'unknown', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [] } } } as typeof client.chain;

    try {
      await getVerifiedAddressAttestationUid(client, {
        address: ADDR,
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND);
    }
  });
});
