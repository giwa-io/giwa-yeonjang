import { getReceiptInclusion } from '@giwa-io/core';
import type { TransactionInclusion } from '@giwa-io/core';
import type { Hash, PublicClient } from 'viem';

/** How long the output waits for the follow-up block lookup. */
export const INCLUSION_LOOKUP_MS = 3_000;

/**
 * How far a just-sent transaction has progressed, for the write commands' output.
 *
 * Runs after the transaction is already on chain, so it must never fail the
 * command: a transient RPC error or rate limit here would otherwise print an
 * error and exit 1 for a transfer that went through, hiding its hash — and an
 * agent that retries on failure would send it twice. When the lookup fails, or
 * takes longer than {@link INCLUSION_LOOKUP_MS} (a slow RPC retrying), the
 * result says `unknown` and the hash is printed without waiting further.
 */
export async function reportInclusion(
  client: { publicClient: PublicClient },
  receipt: { blockHash: Hash },
): Promise<Exclude<TransactionInclusion, 'pending'> | 'unknown'> {
  // Aborted at the budget, so the HTTP request (and its retries) stops too — a
  // caller collecting output after the process exits gets it after 3s, not after
  // the transport's own timeout.
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const giveUp = new Promise<'unknown'>((resolve) => {
    timer = setTimeout(() => {
      stop.abort();
      resolve('unknown');
    }, INCLUSION_LOOKUP_MS);
  });
  try {
    return await Promise.race([
      getReceiptInclusion(client, receipt, { signal: stop.signal }).catch(() => 'unknown' as const),
      giveUp,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
