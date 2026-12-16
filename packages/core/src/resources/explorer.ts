import type { Chain } from 'viem';
import { giwaSepolia } from 'viem/chains';

const EXPLORER_API_URLS: Record<number, string> = {
  [giwaSepolia.id]: 'https://sepolia-explorer.giwa.io/api/v2',
};

/**
 * Returns the Blockscout API v2 base URL for the given chain.
 * Returns undefined for chains without a known explorer (e.g., mainnet not released yet).
 */
export function getExplorerApiUrl(chain: Chain): string | undefined {
  return EXPLORER_API_URLS[chain.id];
}
