import type { Chain } from 'viem';
import { giwaSepolia, giwaSepoliaPreconf } from 'viem/chains';

import { resolveOption } from './env';

/** Help text shared by every command that talks to the chain. */
export const PRECONF_OPTION_DESCRIPTION =
  'Use Flashblocks preconfirmations: faster confirmation (~200ms) and reads ' +
  'from the preconfirmed state (or set GIWA_PRECONF=1). Not final — see docs';

export interface NetworkFlags {
  rpc?: string;
  preconf?: boolean;
}

export interface Network {
  chain: Chain;
  /** Explicit RPC URL, or undefined to use the chain's default endpoint. */
  rpcUrl: string | undefined;
  preconf: boolean;
}

const TRUTHY = new Set(['1', 'true', 'yes', 'on']);

/**
 * Resolve the chain and RPC endpoint from `--rpc` / `--preconf` and their env vars.
 *
 * `--preconf` switches to viem's `giwaSepoliaPreconf`: same chain id, but its
 * default RPC is the Flashblocks endpoint, the receipt is checked every 200ms
 * instead of once per sealed block, and reads default to the `pending` block tag — the
 * preconfirmed state. It is opt-in because the Flashblocks RPC is rate limited
 * and because preconfirmed state is weaker than a sealed block.
 *
 * An explicit `--rpc` still wins over the chain's default endpoint, so
 * `--preconf --rpc <url>` uses that URL with preconfirmation semantics; the URL
 * must then serve Flashblocks for reads to see preconfirmed state.
 */
export function resolveNetwork(flags: NetworkFlags): Network {
  const preconf =
    flags.preconf === true || TRUTHY.has((process.env.GIWA_PRECONF ?? '').trim().toLowerCase());
  return {
    chain: preconf ? giwaSepoliaPreconf : giwaSepolia,
    rpcUrl: resolveOption(flags.rpc, 'GIWA_RPC_URL'),
    preconf,
  };
}
