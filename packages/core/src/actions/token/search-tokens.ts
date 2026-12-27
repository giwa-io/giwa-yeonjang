import { getAddress, formatUnits } from 'viem';
import type { Address } from 'viem';

import type { GIWAReadClient } from '../../client/types';
import type { SearchTokensParams, TokenSearchResult } from './types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { getExplorerApiUrl } from '../../resources/explorer';
import { parseTokenDecimals } from '../../resources/token-decimals';

/** Per-request deadline for explorer lookups. See the fetch call for rationale. */
const EXPLORER_TIMEOUT_MS = 8_000;
const MAX_SEARCH_PAGES = 10;


interface BlockscoutTokenItem {
  address_hash: string;
  name: string;
  symbol: string;
  decimals: string;
  total_supply: string;
  holders_count: string;
  icon_url?: string;
}

/**
 * Search for ERC-20 tokens by name or symbol via the Blockscout explorer API.
 *
 * Sends a query to the chain's configured Blockscout instance and returns
 * normalised token metadata for every match. The chain is derived from the
 * read-only client.
 *
 * @param client - A read-only GIWA client that provides chain context.
 * @param params - Search parameters containing the query string.
 * @returns An array of matching {@link TokenSearchResult} entries (may be empty).
 *
 * @throws {GIWAError} `TOKEN_SEARCH_FAILED` if no explorer is configured for the chain.
 * @throws {GIWAError} `TOKEN_SEARCH_FAILED` if the Blockscout API returns a non-OK response.
 * @throws {GIWAError} `TOKEN_SEARCH_FAILED` on network errors or result normalisation failures.
 *
 * @example
 * ```ts
 * const results = await searchTokens(client, { query: 'usdc' });
 * results.forEach(t => console.log(t.symbol, t.address));
 * ```
 */
export async function searchTokens(
  client: GIWAReadClient,
  params: SearchTokensParams,
): Promise<TokenSearchResult[]> {
  const chain = client.chain;
  const explorerUrl = getExplorerApiUrl(chain);

  if (!explorerUrl) {
    throw new GIWAError({
      code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
      message: `No explorer configured for chain ${chain.name ?? chain.id}.`,
      details: { reason: 'no explorer configured for chain', chainId: chain.id },
    });
  }

  const items: BlockscoutTokenItem[] = [];
  const seen = new Set<string>();
  let cursor: Record<string, string | number | boolean> = {};
  try {
    for (let page = 0; page < MAX_SEARCH_PAGES; page += 1) {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(cursor)) query.set(key, String(value));
      // A cursor cannot replace the user's search or the ERC-20 filter.
      query.set('q', params.query);
      query.set('type', 'ERC-20');
      const response = await fetch(`${explorerUrl}/tokens?${query}`, {
        signal: AbortSignal.timeout(EXPLORER_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new GIWAError({
          code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
          message: `Blockscout API returned ${response.status}.`,
          details: { reason: 'api error', status: response.status },
        });
      }
      const data: unknown = await response.json();
      if (!data || typeof data !== 'object' || !Array.isArray((data as { items?: unknown }).items)) {
        throw new GIWAError({
          code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
          message: 'Blockscout returned an invalid token search page.',
          details: { reason: 'invalid response', page: page + 1 },
        });
      }
      items.push(...(data as { items: BlockscoutTokenItem[] }).items);
      const next = (data as { next_page_params?: unknown }).next_page_params;
      // Older explorers omit the cursor on their only page.
      if (next === null || next === undefined) break;
      if (typeof next !== 'object' || Array.isArray(next) || Object.keys(next).length === 0
        || !Object.values(next).every((v) => typeof v === 'string' || typeof v === 'boolean'
          || (typeof v === 'number' && Number.isFinite(v)))) {
        throw new GIWAError({
          code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
          message: 'Blockscout returned an invalid token search cursor.',
          details: { reason: 'invalid cursor' },
        });
      }
      cursor = next as typeof cursor;
      const fingerprint = JSON.stringify(Object.entries(cursor).sort(([a], [b]) => a.localeCompare(b)));
      if (seen.has(fingerprint) || page + 1 === MAX_SEARCH_PAGES) {
        throw new GIWAError({
          code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
          message: 'Token search pagination did not complete; refusing to return partial results.',
          details: { reason: seen.has(fingerprint) ? 'repeated cursor' : 'page limit', maxPages: MAX_SEARCH_PAGES },
        });
      }
      seen.add(fingerprint);
    }
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
      message: 'Failed to search tokens.',
      cause: error instanceof Error ? error : undefined,
      details: { reason: 'network error' },
    });
  }

  // An indexer may repeat a boundary item between pages. Keep its first occurrence.
  const results = items.map((item, index) => {
    try {
      // `decimals` arrives as a JSON string, so neither the on-chain uint8 ceiling
      // nor numeric parsing can be assumed. parseTokenDecimals requires the whole
      // string to be a decimal integer in range — `parseInt` would accept "18abc"
      // as 18 and "1e5" as 1.
      const decimals = parseTokenDecimals(item.decimals, 0);

      const totalSupply = BigInt(item.total_supply || '0');
      const parsedHolders = parseInt(item.holders_count, 10);
      const holders = Number.isNaN(parsedHolders) ? 0 : parsedHolders;

      return {
        address: getAddress(item.address_hash) as Address,
        name: item.name,
        symbol: item.symbol,
        decimals,
        totalSupply,
        formattedTotalSupply: formatUnits(totalSupply, decimals),
        holders,
        iconUrl: item.icon_url || undefined,
      };
    } catch (error) {
      if (error instanceof GIWAError) throw error;
      throw new GIWAError({
        code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
        message: 'Failed to normalize token search result item.',
        cause: error instanceof Error ? error : undefined,
        details: { reason: 'normalization error', itemIndex: index },
      });
    }
  });
  const addresses = new Set<Address>();
  return results.filter((item) => {
    if (addresses.has(item.address)) return false;
    addresses.add(item.address);
    return true;
  });
}
