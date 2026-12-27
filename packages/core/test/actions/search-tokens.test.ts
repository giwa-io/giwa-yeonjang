import { describe, it, expect, vi, afterEach } from 'vitest';
import { giwaSepolia } from 'viem/chains';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { searchTokens } from '../../src/actions/token/search-tokens';
import type { GIWAReadClient } from '../../src/client/types';

// Mock global fetch
const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

afterEach(() => {
  fetchMock.mockReset();
});

function createMockClient(chainOverride?: any): GIWAReadClient {
  return {
    publicClient: {} as any,
    chain: chainOverride ?? giwaSepolia,
  } as GIWAReadClient;
}

describe('searchTokens', () => {
  it('should return parsed token results from Blockscout', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [
          {
            address_hash: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
            name: 'USD Coin',
            symbol: 'USDC',
            decimals: '6',
            total_supply: '1000000000000000',
            holders_count: '12340',
            icon_url: 'https://example.com/usdc.png',
          },
        ],
      }),
    });

    const results = await searchTokens(createMockClient(), { query: 'usdc' });

    expect(results).toHaveLength(1);
    expect(results[0].symbol).toBe('USDC');
    expect(results[0].holders).toBe(12340);
    expect(results[0].transferCount).toBeUndefined();
    expect(results[0].totalSupply).toBe(1000000000000000n);
    expect(results[0].decimals).toBe(6);
  });

  it('should return empty array when no results', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [] }),
    });

    const results = await searchTokens(createMockClient(), { query: 'nonexistent' });
    expect(results).toEqual([]);
  });

  it('should throw TOKEN_SEARCH_FAILED on network error', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Network error'));

    try {
      await searchTokens(createMockClient(), { query: 'usdc' });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.TOKEN_SEARCH_FAILED);
    }
  });

  it('should throw TOKEN_SEARCH_FAILED when explorer URL not available', async () => {
    const unknownChain = { id: 999999, name: 'Unknown' } as any;

    try {
      await searchTokens(createMockClient(unknownChain), { query: 'usdc' });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.TOKEN_SEARCH_FAILED);
    }
  });

  it('should throw TOKEN_SEARCH_FAILED on non-ok response', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });

    try {
      await searchTokens(createMockClient(), { query: 'usdc' });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.TOKEN_SEARCH_FAILED);
    }
  });

  it('should handle missing/empty fields gracefully', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [
          {
            address_hash: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
            name: 'Test',
            symbol: 'TST',
            decimals: '',
            total_supply: '',
            holders_count: '',
          },
        ],
      }),
    });

    const results = await searchTokens(createMockClient(), { query: 'test' });
    expect(results[0].decimals).toBe(0);
    expect(results[0].totalSupply).toBe(0n);
    expect(results[0].holders).toBe(0);
    expect(results[0].iconUrl).toBeUndefined();
  });

  it('clamps an out-of-range decimals from the explorer', async () => {
    // The explorer sends decimals as a JSON string, so the on-chain uint8 ceiling
    // does not apply by the time it reaches us. Left unchecked, formatUnits would
    // build a string with that many fractional digits.
    for (const bad of ['100000', '-5', '78']) {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          items: [
            {
              address_hash: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
              name: 'Test',
              symbol: 'TST',
              decimals: bad,
              total_supply: '1000',
              holders_count: '1',
            },
          ],
        }),
      });

      const results = await searchTokens(createMockClient(), { query: 'test' });
      expect(results[0].decimals).toBe(0);
      // formattedTotalSupply stays a sane length rather than a 100k-digit string.
      expect(results[0].formattedTotalSupply.length).toBeLessThan(40);
    }
  });

  it('accepts decimals at the upper bound', async () => {
    // 77 is the largest value for which 10^decimals still fits in uint256.
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [
          {
            address_hash: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
            name: 'Test',
            symbol: 'TST',
            decimals: '77',
            total_supply: '1000',
            holders_count: '1',
          },
        ],
      }),
    });

    const results = await searchTokens(createMockClient(), { query: 'test' });
    expect(results[0].decimals).toBe(77);
  });

  it('should re-throw GIWAError from non-ok response as-is', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403 });
    try {
      await searchTokens(createMockClient(), { query: 'test' });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.TOKEN_SEARCH_FAILED);
    }
  });

  it('should wrap non-Error fetch throws', async () => {
    fetchMock.mockRejectedValueOnce('network down');
    try {
      await searchTokens(createMockClient(), { query: 'test' });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });

  it('rejects a missing items array instead of reporting no matches', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({}),
    });
    await expect(searchTokens(createMockClient(), { query: 'test' })).rejects.toMatchObject({ code: GIWAErrorCode.TOKEN_SEARCH_FAILED });
  });

  it('should throw TOKEN_SEARCH_FAILED when item normalization fails (invalid address)', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [
          {
            address_hash: 'not-a-valid-address',
            name: 'Bad Token',
            symbol: 'BAD',
            decimals: '18',
            total_supply: '0',
            holders_count: '0',
          },
        ],
      }),
    });

    try {
      await searchTokens(createMockClient(), { query: 'bad' });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.TOKEN_SEARCH_FAILED);
    }
  });

  it('should use chain from client', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [] }),
    });

    await searchTokens(createMockClient(), { query: 'test' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('sepolia-explorer.giwa.io'),
      // A deadline is attached so an unresponsive explorer cannot hold the caller
      // for Node's 300s default.
      expect.objectContaining({ signal: expect.anything() }),
    );
  });
});
