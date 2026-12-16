import { describe, it, expect, vi, afterEach } from 'vitest';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { isVerifiedAddress } from '../../../src/actions/dojang/is-verified-address';
import { createMockReadClient } from '../../helpers/mock-transport';

const ADDR = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const ATTESTER_ID = ('0x' + 'aa'.repeat(32)) as `0x${string}`;
const DOJANG_OVERRIDE = '0x1234567890abcdef1234567890abcdef12345678' as const;

afterEach(() => { vi.restoreAllMocks(); });

describe('isVerifiedAddress', () => {
  it('should return true when readContract returns true', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(true);

    const result = await isVerifiedAddress(client, {
      address: ADDR,
      attesterId: ATTESTER_ID,
    });

    expect(result).toBe(true);
  });

  it('should return false when readContract returns false', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(false);

    const result = await isVerifiedAddress(client, {
      address: ADDR,
      attesterId: ATTESTER_ID,
    });

    expect(result).toBe(false);
  });

  it('should call readContract with correct args', async () => {
    const client = createMockReadClient();
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(true);

    await isVerifiedAddress(client, {
      address: ADDR,
      attesterId: ATTESTER_ID,
    });

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      functionName: 'isVerified',
      args: [ADDR, ATTESTER_ID],
    }));
  });

  it('should throw DOJANG_QUERY_FAILED on readContract error', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(new Error('RPC failure'));

    try {
      await isVerifiedAddress(client, {
        address: ADDR,
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
    }
  });

  it('should throw DOJANG_ADDRESS_NOT_FOUND when chain has no addresses and no override', async () => {
    const client = createMockReadClient();
    // Override chain to one without dojang addresses
    (client as { chain: typeof client.chain }).chain = { id: 999999, name: 'unknown', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [] } } } as typeof client.chain;

    try {
      await isVerifiedAddress(client, {
        address: ADDR,
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND);
    }
  });

  it('should use provided dojangScrollAddress override', async () => {
    const client = createMockReadClient();
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(true);

    await isVerifiedAddress(client, {
      address: ADDR,
      attesterId: ATTESTER_ID,
      dojangScrollAddress: DOJANG_OVERRIDE,
    });

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      address: DOJANG_OVERRIDE,
    }));
  });
});
