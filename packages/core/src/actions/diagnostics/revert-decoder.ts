import { decodeErrorResult, numberToHex } from 'viem';
import type { Abi, Address, Hash, Hex, PublicClient } from 'viem';

import { causeChain } from '../../errors/cause-chain';
import { blockStillCanonical, isRevertAnswer } from './pinned-block';
import type { DecodedError } from './types';

/** Whole bytes of hex: `0x` and an even number of digits. */
export const isHexBytes = (value: unknown): value is Hex => typeof value === 'string' && /^0x(?:[0-9a-fA-F]{2})*$/.test(value);

/**
 * The node's answer that the call reverted, with the data it returned — `null`
 * data when it returned none, `null` overall when nothing in the chain says it
 * reverted. Data counts only from an error that is that answer: hex attached
 * to another error (a block not found, a rate limit) is no revert data. Read
 * cycle-safely, the first revert answer with whole bytes of data first.
 */
function revertOf(err: unknown): { data: Hex | null } | null {
  let reverted = false;
  for (const e of causeChain(err)) {
    if (!isRevertAnswer(e)) continue;
    reverted = true;
    const raw = (e as { data?: unknown }).data;
    const data = raw !== null && typeof raw === 'object' ? (raw as { data?: unknown }).data : raw;
    if (isHexBytes(data)) return { data };
  }
  return reverted ? { data: null } : null;
}

/** What a replay of the transaction at its block showed. */
export type ReplayOutcome =
  /** It reverted; `data` is what the node returned with it — null when it returned none. */
  | { kind: 'reverted'; data: Hex | null }
  /** It ran without reverting (on the state after its block, which can differ). */
  | { kind: 'not-reverted' }
  /**
   * The replay told nothing: it failed for another reason (a rate limit, an RPC
   * that does not take a block hash), or the block still could not be read.
   */
  | { kind: 'unread' };

/** The transaction to replay, at its original block. */
type ReplayedTransaction = {
  from: Address;
  to: Address | null;
  data: Hex;
  value: bigint;
  gas: bigint;
  blockNumber: bigint;
  blockHash?: Hash | null;
};

/**
 * Replay a transaction via `eth_call` at its original block to extract revert data.
 *
 * With `blockHash`, the call is pinned to that block (EIP-1898,
 * `requireCanonical`), not just its height: if the block was replaced, a replay
 * at the same height would read another block's state and attach its failure to
 * this transaction. That case throws {@link BlockNotCanonicalError} — when
 * the node says the block is not canonical, or does not find it and another
 * block is now at its height — and a block not found at all, nor anything at its
 * height, throws {@link BlockUnconfirmedError}.
 *
 * Returns the hex-encoded revert data on failure, or `null` if the call succeeds
 * (no revert), reverts without data, cannot be replayed (contract creation), or
 * the replay fails — {@link replayRevert} tells these apart.
 */
export async function extractRevertData(
  publicClient: PublicClient,
  tx: ReplayedTransaction,
): Promise<Hex | null> {
  const outcome = await replayRevert(publicClient, tx);
  return outcome.kind === 'reverted' ? outcome.data : null;
}

/**
 * {@link extractRevertData}, telling apart a revert without data, a call that
 * does not revert, and a replay that showed nothing. Only a confirmed revert
 * says anything about the reason; a contract creation (no address to call) is
 * `unread`.
 */
export async function replayRevert(publicClient: PublicClient, tx: ReplayedTransaction): Promise<ReplayOutcome> {
  return replay(publicClient, tx, true);
}

async function replay(
  publicClient: PublicClient,
  tx: ReplayedTransaction,
  retry: boolean,
): Promise<ReplayOutcome> {
  // Contract creation — cannot replay via eth_call
  if (!tx.to) return { kind: 'unread' };

  try {
    // A plain eth_call, not viem's call: that one follows an `OffchainLookup`
    // revert with CCIP Read — HTTP requests to whatever URL the answer names —
    // and reports their result instead of this block's.
    await publicClient.request({
      method: 'eth_call',
      params: [
        { from: tx.from, to: tx.to, data: tx.data, value: numberToHex(tx.value), gas: numberToHex(tx.gas) },
        tx.blockHash ? { blockHash: tx.blockHash, requireCanonical: true } : numberToHex(tx.blockNumber),
      ],
    });
    return { kind: 'not-reverted' };
  } catch (err) {
    // The node ran it and it reverted (with its data, or none).
    const revert = revertOf(err);
    if (revert) return { kind: 'reverted', data: revert.data };
    if (!tx.blockHash) return { kind: 'unread' };
    // Not found by hash, yet still the block at its height (a node that did not
    // have it yet): once more, still pinned — a replay at the height could run on
    // a block that replaced it in between. A replaced block throws.
    const canonical = await blockStillCanonical(publicClient, err, { hash: tx.blockHash, number: tx.blockNumber });
    if (canonical && retry) return replay(publicClient, tx, false);
    // The replay failed for another reason (a rate limit, a block-hash parameter
    // the RPC refuses, …), or the block still cannot be read.
    return { kind: 'unread' };
  }
}

/**
 * Decode hex revert data into a structured error result.
 *
 * Handles `Error(string)`, `Panic(uint256)`, and custom errors (when ABI provided).
 * Returns `null` when the data is empty or the error selector is unknown.
 */
export function decodeRevertData(revertData: Hex, abi?: Abi): DecodedError | null {
  // Empty or too-short data (fewer than 4 bytes: '0x' + 8 hex chars = length 10) cannot be decoded
  if (!revertData || revertData === '0x' || revertData.length < 10) return null;

  try {
    // viem automatically appends solidityError and solidityPanic ABIs
    const decoded = decodeErrorResult({ abi: abi ?? [], data: revertData });
    return { errorName: decoded.errorName, args: decoded.args };
  } catch {
    // Unknown error selector or decode failure
    return null;
  }
}
