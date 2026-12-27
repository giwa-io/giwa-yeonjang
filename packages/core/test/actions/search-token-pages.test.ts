import { afterEach, describe, expect, it, vi } from 'vitest';
import { giwaSepolia } from 'viem/chains';
import { searchTokens } from '../../src/actions/token/search-tokens';
import type { GIWAReadClient } from '../../src/client/types';

const client = { chain: giwaSepolia } as GIWAReadClient;
const token = (n: number) => ({ address_hash: `0x${n.toString(16).padStart(40, '0')}`,
  name: 'Example', symbol: 'EX', decimals: '18', total_supply: '1', holders_count: '1' });
const page = (items: unknown, cursor: unknown = null) => ({ ok: true,
  json: async () => ({ items, next_page_params: cursor }) });
afterEach(() => vi.unstubAllGlobals());

describe('token search pagination', () => {
  it('collects pages, deduplicates boundary tokens, and retains query and type', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(page([token(1)], { items_count: 50, q: 'wrong', type: 'ERC-721' }))
      .mockResolvedValueOnce(page([token(1), token(2)]));
    vi.stubGlobal('fetch', fetch);
    const result = await searchTokens(client, { query: 'a & b' });
    expect(result).toHaveLength(2);
    const url = new URL(fetch.mock.calls[1][0]);
    expect(url.searchParams.get('q')).toBe('a & b');
    expect(url.searchParams.get('type')).toBe('ERC-20');
    expect(url.searchParams.get('items_count')).toBe('50');
  });
  it.each([undefined, null, {}, 'bad', 42])('rejects malformed items %j with a domain error', async (items) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(page(items)));
    await expect(searchTokens(client, { query: 'a' })).rejects.toMatchObject({ code: 'TOKEN_SEARCH_FAILED' });
  });
  it.each([null, 42, {}])('wraps malformed item %j with a domain error', async (item) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(page([item])));
    await expect(searchTokens(client, { query: 'a' })).rejects.toMatchObject({ code: 'TOKEN_SEARCH_FAILED' });
  });
  it.each([{}, [], 'bad', { cursor: {} }, { cursor: null }, { cursor: Infinity }])('rejects invalid cursor %j', async (cursor) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(page([], cursor)));
    await expect(searchTokens(client, { query: 'a' })).rejects.toMatchObject({ code: 'TOKEN_SEARCH_FAILED' });
  });
  it('rejects a repeated cursor without returning the first page as a complete result', async () => {
    const fetch = vi.fn().mockResolvedValue(page([token(1)], { items_count: 50 }));
    vi.stubGlobal('fetch', fetch);
    await expect(searchTokens(client, { query: 'a' })).rejects.toMatchObject({ details: { reason: 'repeated cursor' } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('stops at ten pages and rejects incomplete results', async () => {
    let cursor = 0;
    const fetch = vi.fn().mockImplementation(async () => page([], { items_count: ++cursor }));
    vi.stubGlobal('fetch', fetch);
    await expect(searchTokens(client, { query: 'a' })).rejects.toMatchObject({ details: { reason: 'page limit' } });
    expect(fetch).toHaveBeenCalledTimes(10);
  });
  it('rejects when a later page fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page([token(1)], { items_count: 50 }))
      .mockResolvedValueOnce({ ok: false, status: 503 }));
    await expect(searchTokens(client, { query: 'a' })).rejects.toMatchObject({ code: 'TOKEN_SEARCH_FAILED' });
  });
});
