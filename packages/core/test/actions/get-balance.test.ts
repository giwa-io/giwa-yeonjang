import { describe, it, expect, vi } from 'vitest';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { getBalance } from '../../src/actions/balance/get-balance';
import { createMockReadClient } from '../helpers/mock-transport';

const VALID_ADDRESS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

describe('getBalance', () => {
  it('should return ETH balance with formatted string', async () => {
    const balanceWei = '0xDE0B6B3A7640000'; // 1 ETH
    const client = createMockReadClient({
      eth_getBalance: () => balanceWei,
    });

    const result = await getBalance(client, { address: VALID_ADDRESS });

    expect(result.address).toBe(VALID_ADDRESS);
    expect(result.balance).toBe(1000000000000000000n);
    expect(result.formatted).toBe('1');
  });

  it('should throw BALANCE_INVALID_ADDRESS for invalid address', async () => {
    const client = createMockReadClient();
    try {
      await getBalance(client, { address: 'not-an-address' as `0x${string}` });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.BALANCE_INVALID_ADDRESS);
    }
  });

  it('should throw BALANCE_FAILED on RPC error', async () => {
    const client = createMockReadClient({
      eth_getBalance: () => { throw new Error('RPC down'); },
    });
    try {
      await getBalance(client, { address: VALID_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.BALANCE_FAILED);
    }
  });

  it('should re-throw GIWAError as-is', async () => {
    const client = createMockReadClient();
    const customError = new GIWAError({ code: GIWAErrorCode.BALANCE_FAILED, message: 'custom' });
    vi.spyOn(client.publicClient, 'getBalance').mockRejectedValue(customError);
    try {
      await getBalance(client, { address: VALID_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBe(customError);
    }
  });

  it('should wrap non-Error throws in GIWAError', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'getBalance').mockRejectedValue('string error');
    try {
      await getBalance(client, { address: VALID_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.BALANCE_FAILED);
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });

  it('should handle zero balance', async () => {
    const client = createMockReadClient({
      eth_getBalance: () => '0x0',
    });
    const result = await getBalance(client, { address: VALID_ADDRESS });
    expect(result.balance).toBe(0n);
    expect(result.formatted).toBe('0');
  });
});
