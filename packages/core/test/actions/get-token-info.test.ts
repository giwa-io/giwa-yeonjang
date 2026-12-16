import { describe, it, expect, vi } from 'vitest';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { getTokenInfo } from '../../src/actions/token/get-token-info';
import { createMockReadClient } from '../helpers/mock-transport';

const USDC_ADDRESS = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';

describe('getTokenInfo', () => {
  it('should return token metadata', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockImplementation(async (args: any) => {
      if (args.functionName === 'name') return 'USD Coin';
      if (args.functionName === 'symbol') return 'USDC';
      if (args.functionName === 'decimals') return 6;
      if (args.functionName === 'totalSupply') return 1000000000000000n;
      throw new Error(`Unexpected: ${args.functionName}`);
    });

    const result = await getTokenInfo(client, { token: USDC_ADDRESS });

    expect(result.name).toBe('USD Coin');
    expect(result.symbol).toBe('USDC');
    expect(result.decimals).toBe(6);
    expect(result.totalSupply).toBe(1000000000000000n);
    expect(result.formattedTotalSupply).toBe('1000000000');
  });

  it('should throw TOKEN_INVALID_ADDRESS for invalid token', async () => {
    const client = createMockReadClient();
    try {
      await getTokenInfo(client, { token: 'bad' as `0x${string}` });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.TOKEN_INVALID_ADDRESS);
    }
  });

  it('should throw TOKEN_INFO_FAILED on RPC error', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(new Error('RPC error'));

    try {
      await getTokenInfo(client, { token: USDC_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.TOKEN_INFO_FAILED);
    }
  });

  it('should re-throw GIWAError as-is', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(
      new GIWAError({ code: GIWAErrorCode.TOKEN_INFO_FAILED, message: 'custom' }),
    );
    try {
      await getTokenInfo(client, { token: USDC_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).message).toBe('custom');
    }
  });

  it('should use shortMessage when error is a BaseError', async () => {
    const { BaseError } = await import('viem');
    const client = createMockReadClient();
    const baseErr = new BaseError('token query failed');
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(baseErr);
    try {
      await getTokenInfo(client, { token: USDC_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.TOKEN_INFO_FAILED);
      expect((error as GIWAError).message).toContain('Token info query failed');
    }
  });

  it('should wrap non-Error throws in GIWAError', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue('string error');
    try {
      await getTokenInfo(client, { token: USDC_ADDRESS });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });
});
