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

  let data: { items: BlockscoutTokenItem[] };

  try {
    const response = await fetch(
      `${explorerUrl}/tokens?q=${encodeURIComponent(params.query)}&type=ERC-20`,
      // Without a deadline an unresponsive explorer stalls the caller for Node's
      // 300s default. A token search is interactive; failing fast is better.
      { signal: AbortSignal.timeout(EXPLORER_TIMEOUT_MS) },
    );

    if (!response.ok) {
      throw new GIWAError({
        code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
        message: `Blockscout API returned ${response.status}.`,
        details: { reason: 'api error', status: response.status },
      });
    }

    data = await response.json() as { items: BlockscoutTokenItem[] };
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
      message: 'Failed to search tokens.',
      cause: error instanceof Error ? error : undefined,
      details: { reason: 'network error' },
    });
  }

  return (data.items ?? []).map((item, index) => {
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
}
