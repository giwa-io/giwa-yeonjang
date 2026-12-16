import type { Address, Hash, Hex, PublicClient } from 'viem';

import type { TraceCall, TraceUnavailableReason } from './types';
import { causeChain } from '../../errors/cause-chain';
import { isHexBytes } from './revert-decoder';

/**
 * Raw trace call structure from Geth's `callTracer` response.
 */
interface RawTraceCall {
  type: string;
  from: string;
  to?: string;
  gas?: string;
  gasUsed?: string;
  input: string;
  output?: string;
  error?: string;
  revertReason?: string;
  value?: string;
  calls?: RawTraceCall[];
}

/** Maximum recursion depth to prevent stack overflow from malicious RPC responses. */
const MAX_TRACE_DEPTH = 256;

export interface TraceResult {
  /** Flattened call tree, or null when the trace could not be fetched. */
  calls: TraceCall[] | null;
  /**
   * Return data of the top-level call when it failed — the revert data of the
   * transaction as it actually executed. `'0x'` when the trace explicitly shows
   * the failed call returned nothing. Null when the call succeeded, the trace
   * has no usable output, or the trace is unavailable.
   */
  revertData: Hex | null;
  /** Why `calls` is null; null when the trace was fetched. */
  unavailableReason: TraceUnavailableReason | null;
  /**
   * The top-level frame as the tracer gave it, to check it is this transaction's
   * (its kind, sender, recipient and input); null without a trace.
   */
  root?: { type: string; from: string; to: string | null; input: string } | null;
}

/**
 * `-32016 over rate limit` is what the public GIWA RPC returns; `-32007` is the
 * per-second request limit viem itself names, and `429` the code some providers
 * put in a JSON-RPC error over HTTP 200. `-32005` is not here: providers also use
 * it for fixed limits ("limit exceeded" on a response size or range) that waiting
 * does not fix — it counts as rate limiting only when the message says so.
 */
const RATE_LIMIT_CODES = new Set([-32016, -32007, 429]);
/** Method not found / not supported, and EIP-1193's `4200 Unsupported Method` (a `custom()` provider's). */
const UNSUPPORTED_CODES = new Set([-32601, -32004, 4200]);

/**
 * "Not available" alone is not enough: a node that serves tracing can still answer
 * `-32000 historical state is not available` for an old block. Only a message
 * that is about the method or namespace means the RPC does not offer it.
 */
const ABOUT_METHOD = String.raw`(?:method|namespace|debug_\w+)`;
const NOT_OFFERED = String.raw`not (?:supported|whitelisted|available|enabled)`;
// Within one sentence and one line only, so the method name in a request body
// cannot pair with an unrelated "not available" further down.
const UNSUPPORTED_MESSAGE = new RegExp(
  String.raw`method not found|${ABOUT_METHOD}\b[^.\n]*?\b${NOT_OFFERED}|\b${NOT_OFFERED}\b[^.\n]*?${ABOUT_METHOD}`,
  'i',
);

/**
 * Classify a debug_traceTransaction failure.
 *
 * The public GIWA RPC serves `debug_traceTransaction`, but rate limits bursts
 * with `-32016 over rate limit`.
 * Reporting that the same way as "this node has no debug namespace" sends the
 * user looking for a different RPC when they only need to wait.
 */
function classifyTraceError(error: unknown): TraceUnavailableReason {
  const chain = causeChain(error) as Array<{ code?: unknown; status?: unknown; message?: unknown; details?: unknown }>;
  // The server's own answer first — its HTTP status or JSON-RPC code, anywhere in
  // the chain — over any wrapper's wording: an outer message can name the method
  // or say "not supported" while the response under it was a 429.
  for (const { code, status } of chain) {
    if ((typeof code === 'number' && RATE_LIMIT_CODES.has(code)) || status === 429) return 'rate-limited';
  }
  for (const { code } of chain) {
    if (typeof code === 'number' && UNSUPPORTED_CODES.has(code)) return 'unsupported';
  }
  // Then what the server said, innermost first: viem's own message also carries
  // the request body (which names debug_traceTransaction) and the URL; `details`
  // is the server's text.
  for (const { message, details } of [...chain].reverse()) {
    const text = typeof details === 'string' ? details : typeof message === 'string' ? message : '';
    if (/rate limit|too many requests/i.test(text)) return 'rate-limited';
    if (UNSUPPORTED_MESSAGE.test(text)) return 'unsupported';
  }
  return 'failed';
}

/**
 * Fetch the execution trace for a transaction via `debug_traceTransaction`.
 *
 * Never throws: when the trace is unavailable, `calls` is null and
 * `unavailableReason` says why.
 */
export async function traceTransaction(
  publicClient: PublicClient,
  hash: Hash,
): Promise<TraceResult> {
  try {
    // debug_traceTransaction is not part of viem's standard RPC schema,
    // so we use as any for the request call and type the result explicitly.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await (publicClient as any).request({
      method: 'debug_traceTransaction',
      params: [hash, { tracer: 'callTracer', tracerConfig: { onlyTopCall: false } }],
    }) as RawTraceCall;
    const output = result.output;
    // An explicit '0x' is kept: it is the real answer ("reverted with no data"),
    // and replaying against post-block state could report an error the
    // transaction never hit. Only whole bytes: `0x1` is no revert data, so it
    // leaves the answer to the replay.
    const revertData = result.error && isHexBytes(output) ? output : null;
    return {
      calls: flattenTrace(result, 0),
      revertData,
      unavailableReason: null,
      root: { type: String(result.type ?? ''), from: String(result.from ?? ''), to: result.to ?? null, input: String(result.input ?? '') },
    };
  } catch (error) {
    return { calls: null, revertData: null, unavailableReason: classifyTraceError(error) };
  }
}

/**
 * Fetch the execution trace as a flat call list, or `null` when unavailable.
 *
 * Kept for callers that only need the calls; {@link traceTransaction} also
 * returns the revert data and the reason a trace is missing.
 */
export async function fetchTrace(
  publicClient: PublicClient,
  hash: Hash,
): Promise<TraceCall[] | null> {
  return (await traceTransaction(publicClient, hash)).calls;
}

/**
 * Recursively flatten a nested call tree into a flat list with depth info.
 * Depth is capped at MAX_TRACE_DEPTH to prevent stack overflow.
 */
function flattenTrace(call: RawTraceCall, depth: number): TraceCall[] {
  if (depth > MAX_TRACE_DEPTH) return [];

  const entry: TraceCall = {
    type: call.type,
    from: call.from as Address,
    to: (call.to || null) as Address,
    gasUsed: BigInt(call.gasUsed ?? '0'),
    depth,
  };

  // Only include error/revertReason when present
  if (call.error) entry.error = call.error;
  if (call.revertReason) entry.revertReason = call.revertReason;

  const result: TraceCall[] = [entry];

  if (call.calls) {
    for (const child of call.calls) {
      result.push(...flattenTrace(child, depth + 1));
    }
  }

  return result;
}
