import { ExecutionRevertedError } from 'viem';
import type { Hash, PublicClient } from 'viem';

import { causeChain } from '../../errors/cause-chain';

/** A call pinned to a block hash failed because the block was replaced (a reorg). */
export class BlockNotCanonicalError extends Error {
  constructor() {
    super('The block the call was pinned to is no longer canonical.');
    this.name = 'BlockNotCanonicalError';
  }
}

/**
 * A call pinned to a block hash did not find the block, and its height shows
 * nothing either — no block there (the head rolled back past it, and no block
 * replaces it yet) or the lookup failed. Whether the transaction is still in
 * that block has to be checked another way (its receipt).
 */
export class BlockUnconfirmedError extends Error {
  constructor() {
    super('The block the call was pinned to was not found, nor any block at its height.');
    this.name = 'BlockUnconfirmedError';
  }
}

type ChainedError = { code?: unknown; details?: unknown; message?: unknown; cause?: unknown };

function* causes(err: unknown): Generator<ChainedError> {
  for (const e of causeChain(err)) yield e as ChainedError;
}

function says(e: ChainedError, pattern: RegExp): boolean {
  return [e.details, e.message].some((text) => typeof text === 'string' && pattern.test(text));
}

/**
 * The node ran the call and it reverted. Checked before any block error: a
 * revert reason is free text (`execution reverted: Asset reference is not
 * canonical`) and must not be read as an answer about the block.
 */
export function isExecutionRevert(err: unknown): boolean {
  for (const e of causes(err)) {
    if (isRevertAnswer(e)) return true;
  }
  return false;
}

/** One error of a chain: the node's answer that the call reverted. */
export function isRevertAnswer(e: unknown): boolean {
  const c = e as ChainedError;
  return e instanceof ExecutionRevertedError || c?.code === 3 || says(c ?? {}, /execution reverted/i);
}

/** The node knows the block and says it is no longer canonical (Geth). */
const NOT_CANONICAL = /\bhash is not currently canonical\b/i;
/**
 * The node did not find the block: replaced, or not on this node yet (a
 * load-balanced RPC). op-reth answers both with `-32001 block not found:
 * canonical hash 0x…`; Geth with `header for hash not found`.
 */
const BLOCK_MISSING = /\bblock not found\b|\bheader (?:for hash )?not found\b|\bunknown block\b/i;

/**
 * After a call pinned to `block` (EIP-1898, `requireCanonical`) failed: was it
 * the block, and is the block still the one at its height?
 *
 * @throws {BlockNotCanonicalError} The block was replaced: the node says it is
 *   not canonical, or does not find it and another block is now at its height.
 * @throws {BlockUnconfirmedError} The node does not find it, and nothing is
 *   found at its height either.
 * @returns `true` when the node did not find the block but it is still the one
 *   at its height (a node that did not have it yet) — worth one more call,
 *   pinned again. `false` when the failure is not about the block (a revert, a
 *   rate limit, …).
 */
export async function blockStillCanonical(
  publicClient: PublicClient,
  error: unknown,
  block: { hash: Hash; number: bigint },
): Promise<boolean> {
  if (isExecutionRevert(error)) return false;
  const errors = [...causes(error)];
  if (errors.some((e) => says(e, NOT_CANONICAL))) throw new BlockNotCanonicalError();
  if (!errors.some((e) => e.code === -32001 || says(e, BLOCK_MISSING))) return false;
  const atHeight = await publicClient.getBlock({ blockNumber: block.number }).catch(() => null);
  if (!atHeight) throw new BlockUnconfirmedError();
  if (atHeight.hash !== block.hash) throw new BlockNotCanonicalError();
  return true;
}
