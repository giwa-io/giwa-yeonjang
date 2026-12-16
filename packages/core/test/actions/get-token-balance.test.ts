import { describe, it, expect, vi } from 'vitest';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { getTokenBalance } from '../../src/actions/balance/get-token-balance';
import { createMockReadClient } from '../helpers/mock-transport';

const VALID_ADDRESS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const USDC_ADDRESS = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';

describe('getTokenBalance', () => {
  it('should throw TOKEN_INVALID_ADDRESS for invalid token address', async () => {
    const client = createMockReadClient();
    try {
      await getTokenBalance(client, { token: 'bad' as `0x${string}`, address: VALID_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.TOKEN_INVALID_ADDRESS);
    }
  });

  it('should throw BALANCE_INVALID_ADDRESS for invalid holder address', async () => {
    const client = createMockReadClient();
    try {
      await getTokenBalance(client, { token: USDC_ADDRESS, address: 'bad' as `0x${string}` });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.BALANCE_INVALID_ADDRESS);
    }
  });

  it('should return token balance with formatted value', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockImplementation(async (args: any) => {
      if (args.functionName === 'balanceOf') return 1000000n; // 1 USDC
      if (args.functionName === 'decimals') return 6;
      if (args.functionName === 'symbol') return 'USDC';
      throw new Error(`Unexpected call: ${args.functionName}`);
    });

    const result = await getTokenBalance(client, { token: USDC_ADDRESS, address: VALID_ADDRESS });

    expect(result.balance).toBe(1000000n);
    expect(result.formatted).toBe('1');
    expect(result.decimals).toBe(6);
    expect(result.symbol).toBe('USDC');
  });

  it('should throw BALANCE_FAILED on RPC error', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(new Error('RPC error'));

    try {
      await getTokenBalance(client, { token: USDC_ADDRESS, address: VALID_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.BALANCE_FAILED);
    }
  });

  it('should re-throw GIWAError as-is', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(
      new GIWAError({ code: GIWAErrorCode.BALANCE_FAILED, message: 'custom' }),
    );
    try {
      await getTokenBalance(client, { token: USDC_ADDRESS, address: VALID_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).message).toBe('custom');
    }
  });

  it('should use shortMessage when error is a BaseError', async () => {
    const { BaseError } = await import('viem');
    const client = createMockReadClient();
    const baseErr = new BaseError('balance query failed');
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(baseErr);
    try {
      await getTokenBalance(client, { token: USDC_ADDRESS, address: VALID_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.BALANCE_FAILED);
      expect((error as GIWAError).message).toContain('Token balance query failed');
    }
  });

  it('should wrap non-Error throws in GIWAError', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue('string error');
    try {
      await getTokenBalance(client, { token: USDC_ADDRESS, address: VALID_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });
});
