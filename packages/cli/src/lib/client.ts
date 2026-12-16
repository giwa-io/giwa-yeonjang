import { createPublicClient, http } from 'viem';
import type { Chain, PublicClient } from 'viem';
import { giwaSepolia } from 'viem/chains';
import { publicActionsL2 } from 'viem/op-stack';
import type { GIWAReadClient } from '@giwa-io/core';

/**
 * Create a read-only GIWA client for view/pure calls.
 * No private key required — only publicClient and chain are functional.
 *
 * @param rpcUrl - Explicit RPC URL; undefined uses the chain's default endpoint.
 * @param chain - `giwaSepolia`, or `giwaSepoliaPreconf` for `--preconf`
 *   (see `resolveNetwork`).
 *
 * TODO: only GIWA Sepolia variants exist — when giwaMainnet launches, extend
 *       `resolveNetwork` with a network selector rather than adding cases here.
 */
export function createReadOnlyClient(rpcUrl?: string, chain: Chain = giwaSepolia): GIWAReadClient {
  const publicClient = createPublicClient({
    chain,
    transport: http(rpcUrl),
  }).extend(publicActionsL2());

  return {
    publicClient: publicClient as unknown as PublicClient,
    chain,
  };
}
