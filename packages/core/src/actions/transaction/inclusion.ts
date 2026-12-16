import {
  BaseError,
  formatTransactionReceipt,
  hexToBigInt,
  HttpRequestError,
  RpcRequestError,
  SocketClosedError,
  TimeoutError,
  WebSocketRequestError,
  TransactionReceiptNotFoundError,
  UnknownRpcError,
  WaitForTransactionReceiptTimeoutError,
} from 'viem';
import type { Client, Hash, PublicClient, TransactionReceipt } from 'viem';
import { getTransactionReceipt } from 'viem/actions';
import { getAction } from 'viem/utils';

import { causeChain } from '../../errors/cause-chain';
import { takeSignedTransaction } from './signed';
import { isDomException } from '../../errors/dom-exception';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import type { TransactionInclusion } from './types';

/** Any GIWA client — only the public client is used. */
interface ClientWithPublic {
  publicClient: PublicClient;
}

/**
 * Whether a receipt is a Flashblocks preconfirmation or comes from a sealed block.
 *
 * GIWA RPC nodes serve Flashblocks preconfirmations, so a receipt from
 * `waitForTransactionReceipt` (and therefore from `transferEth`, `writeContract`,
 * …) usually arrives before its block is sealed. A preconfirmed receipt carries a
 * provisional block hash that never resolves to a block — the sealed block gets a
 * different hash. So the check is whether *this receipt's* block hash resolves:
 *
 * - `'sealed'`: it does — the receipt, including its `status`, is the sealed result.
 * - `'preconfirmed'`: it does not — the receipt is a preconfirmation, and its
 *   `status` can still differ from the final one, even if the block at that height
 *   has been sealed since. Fetch the receipt again (or use `getTransaction`) for
 *   the sealed result.
 *
 * Comparing block heights is not enough: a sealed block at the receipt's height
 * does not mean the receipt in hand describes it.
 *
 * @param client - Any GIWA client (read-only or signing).
 * @param receipt - A receipt, or anything with its `blockHash`.
 * @throws {@link GIWAError} `TX_QUERY_FAILED` when the block lookup fails (the
 *   viem error in `cause`), or the receipt has no valid block hash.
 *
 * @example
 * ```ts
 * const result = await transferEth(client, { to, amount: '0.01' });
 * const inclusion = await getReceiptInclusion(client, result.receipt);
 * // 'preconfirmed' → the result can still change; do not treat it as final
 * ```
 */
export async function getReceiptInclusion(
  client: ClientWithPublic,
  receipt: { blockHash: Hash },
  { signal }: { signal?: AbortSignal } = {},
): Promise<Exclude<TransactionInclusion, 'pending'>> {
  // The type is not a runtime guarantee. Without a valid hash, viem would look up
  // the latest block instead — and that succeeding would say nothing about this
  // receipt.
  if (!isHash(receipt?.blockHash)) {
    throw new GIWAError({
      code: GIWAErrorCode.TX_QUERY_FAILED,
      message: 'The receipt has no valid block hash, so its inclusion cannot be checked.',
    });
  }
  // `signal` cancels the HTTP request itself (viem's getBlock takes none). Without
  // one, the request goes out as any other, so a viem scope's signal still applies.
  let block: unknown;
  try {
    block = await (client.publicClient.request as (args: unknown, options?: unknown) => Promise<unknown>)(
      { method: 'eth_getBlockByHash', params: [receipt.blockHash, false] },
      signal ? { signal } : undefined,
    );
  } catch (error) {
    // viem's own message carries the request URL and body — an RPC key with them.
    throw new GIWAError({
      code: GIWAErrorCode.TX_QUERY_FAILED,
      message: error instanceof BaseError
        ? `The block lookup failed: ${error.shortMessage}`
        : 'The block lookup failed.',
      cause: error instanceof Error ? error : undefined,
    });
  }
  return block ? 'sealed' : 'preconfirmed';
}

/**
 * Poll until `blockNumber` is sealed or the timeout elapses.
 *
 * GIWA seals a block every second, so a preconfirmed transaction normally needs
 * one or two polls. The deadline also bounds a request still in flight — a slow
 * RPC cannot stretch the wait past `timeoutMs`. A transient failure (a rate
 * limit, a timeout, a dropped connection, a 5xx) is retried at the next poll
 * rather than ending the wait — not before a `Retry-After` the RPC sent, and not
 * at all when that is past the deadline; any other error (a method the RPC does
 * not serve, an auth failure) is thrown at once.
 *
 * @returns `true` once sealed, `false` if the timeout elapsed first or the
 *   caller cancelled (its transport's `fetchOptions.signal`).
 * @throws A non-transient lookup error at once, a transient one whose
 *   `Retry-After` is past the deadline, or the last transient one when lookups
 *   were still failing at the deadline.
 */
export async function waitForBlockSealed(
  client: ClientWithPublic,
  blockNumber: bigint,
  { timeoutMs = 5_000, pollIntervalMs = 250 }: { timeoutMs?: number; pollIntervalMs?: number } = {},
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const caller = callerSignal(client.publicClient);
  let failure: { error: unknown } | null = null;
  for (;;) {
    if (caller?.aborted) return false;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    let pause = pollIntervalMs;
    try {
      // Cancelled at the deadline, not just abandoned: a caller that gives up and
      // retries must not leave requests running behind it.
      // Not retried by viem as well: this loop applies Retry-After against the
      // deadline itself, which viem's own wait (up to Retry-After) would run past.
      const hex = await requestWithin<string>(client.publicClient, { method: 'eth_blockNumber' }, remaining, undefined, { retryCount: 0 });
      if (hex === undefined) {
        if (caller?.aborted) return false;
        break;
      }
      failure = null;
      if (hexToBigInt(hex as `0x${string}`) >= blockNumber) return true;
    } catch (error) {
      if (!isTransient(error)) throw error;
      failure = { error };
      // The server said when to come back: not before, and not past the deadline.
      const retryAfter = retryAfterMs(error);
      if (retryAfter !== undefined) {
        if (Date.now() + retryAfter >= deadline) throw error;
        pause = Math.max(pause, retryAfter);
      }
    }
    // At or past the deadline this sleeps 0 and the next round ends the wait.
    await sleep(Math.min(pause, deadline - Date.now()), caller);
  }
  if (failure) throw failure.error;
  return false;
}

/** The `Retry-After` value in a set of headers — `Headers`, or a plain object a `custom()` provider attached. */
function retryAfterHeader(headers: unknown): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const map = headers as { get?: unknown } & Record<string, unknown>;
  // Header names are case-insensitive: `Headers.get` already is; a plain object
  // is matched key by key.
  const value = typeof map.get === 'function'
    ? (map.get as (name: string) => unknown)('Retry-After')
    : Object.entries(map).find(([name]) => name.toLowerCase() === 'retry-after')?.[1];
  return typeof value === 'string' ? value.trim() : undefined;
}

/**
 * How long an HTTP `Retry-After` (seconds, or an HTTP date) on the error asks to
 * wait. viem keeps the response headers on RpcRequestError (a non-2xx with a
 * JSON-RPC error body) and HttpRequestError; a `custom()` provider's own error
 * may carry them too.
 */
function retryAfterMs(error: unknown): number | undefined {
  for (const e of causeChain(error)) {
    const value = retryAfterHeader((e as { headers?: unknown }).headers);
    if (value === undefined) continue;
    if (!value) return undefined;
    if (/^\d+$/.test(value)) return Number(value) * 1000;
    const at = Date.parse(value);
    return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
  }
  return undefined;
}

/**
 * JSON-RPC codes for load or a node-side hiccup, as viem retries them:
 * `-32016` (GIWA's rate limit), `-32005` (limit exceeded), `-32007`
 * (QuickNode's rate limit), `429` (a rate limit in a JSON-RPC body), `-32603`
 * (internal), `-32002` (resource unavailable), and `-1` — an unknown error: an
 * RPC answering `-1`, or viem's UnknownRpcError around a `custom()` provider's
 * failure (a dropped connection, `ECONNRESET`).
 */
const TRANSIENT_RPC_CODES = new Set([-32016, -32005, -32007, 429, -32603, -32002, -1]);
/** The node does not serve the method: the same refusal whatever the HTTP status. */
const UNSERVED_RPC_CODES = new Set([-32601, -32004]);
const isTransientStatus = (status: number) => status === 408 || status === 429 || status >= 500;
/** An HTTP status that is itself the failure. A 2xx carrying a JSON-RPC error is decided by its code. */
const isFailureStatus = (status: unknown): status is number => typeof status === 'number' && (status < 200 || status >= 300);

/**
 * Whether a failed request is worth another try: a rate limit, a timeout, a
 * dropped connection (HTTP or WebSocket), a 408, 429 or 5xx. A method the RPC does not serve
 * (`-32601`), bad params, or an auth failure (401/403) fails the same way every
 * time. An HTTP status decides the same way whether or not the response had a
 * JSON-RPC error body (viem raises RpcRequestError with one, HttpRequestError
 * without); a JSON-RPC error without one is decided by its code — also when a
 * `custom()` provider threw it and viem wrapped it.
 */
function isTransient(error: unknown): boolean {
  const chain = causeChain(error);
  // A timeout — viem's, or a custom() transport's own (`AbortSignal.timeout()`
  // rejects with a DOMException named TimeoutError) — or a WebSocket that closed
  // or failed under the request.
  if (chain.some((e) => e instanceof TimeoutError)) return true;
  // A request the provider itself aborted (its own AbortController) ends the
  // wait, as viem's retry does not retry an abort either.
  if (chain.some((e) => (e as { name?: unknown }).name === 'AbortError')) return false;
  if (chain.some((e) => e instanceof SocketClosedError || e instanceof WebSocketRequestError)) return true;
  // A DOMException under the error says what happened when there was no answer
  // to go by: a timeout or a network failure passes; anything else (a
  // SyntaxError for a malformed URL, …) fails the same way again.
  const dom = chain.find(isDomException);
  const transientDom = (e: DOMException) => e.name === 'TimeoutError' || e.name === 'NetworkError';
  const http = chain.find((e: unknown): e is HttpRequestError => e instanceof HttpRequestError);
  // No status: no answer came — a dropped connection, unless fetch itself said
  // why (viem wraps what `fetchFn` throws): a DOMException, or Node's TypeError
  // for a URL it cannot parse (`ERR_INVALID_URL`), which fails the same way again.
  const invalidUrl = chain.some((e) => (e as { code?: unknown }).code === 'ERR_INVALID_URL');
  if (http) return http.status !== undefined ? isTransientStatus(http.status) : !invalidUrl && (!dom || transientDom(dom));
  const rpc = chain.find((e: unknown): e is RpcRequestError => e instanceof RpcRequestError);
  if (rpc) {
    if (UNSERVED_RPC_CODES.has(rpc.code)) return false;
    return isFailureStatus(rpc.status) ? isTransientStatus(rpc.status) : TRANSIENT_RPC_CODES.has(rpc.code);
  }
  // A custom() provider's error, which viem wraps (UnknownRpcError, -1, around
  // it). Anything explicit in the chain decides first — an unserved method, an
  // HTTP failure status the provider attached — then the provider's own code:
  // the first one past viem's wrapper (a 2xx with a JSON-RPC error is decided by
  // it, and so is a `-1` the provider gave itself). viem's own `-1` counts only
  // when the provider gave no code at all (a dropped connection, `ECONNRESET`).
  // A DOMException's numeric `code` is its legacy error number, not a JSON-RPC code.
  const fields = chain.filter((e) => !isDomException(e)).map((e) => e as { code?: unknown; status?: unknown });
  const isCode = (code: unknown): code is number => typeof code === 'number';
  if (fields.some(({ code }) => isCode(code) && UNSERVED_RPC_CODES.has(code))) return false;
  const status = fields.map((e) => e.status).find(isFailureStatus);
  if (status !== undefined) return isTransientStatus(status);
  const provider = chain.filter((e) => !(e instanceof UnknownRpcError) && !isDomException(e)).map((e) => (e as { code?: unknown }).code).find(isCode);
  if (provider !== undefined) return TRANSIENT_RPC_CODES.has(provider);
  // No answer from the RPC to go by: the DOMException under the provider's error.
  if (dom) return transientDom(dom);
  return chain.some((e) => e instanceof UnknownRpcError);
}

/**
 * Wait for a transaction receipt after sending it, without ever reporting a
 * failure that has not happened.
 *
 * viem's `waitForTransactionReceipt` runs from the start: it follows a
 * transaction replaced by another with the same nonce. On a preconfirmation
 * chain (`experimental_preconfirmationTime`, viem's `giwaSepoliaPreconf`) the
 * receipt is also polled directly at that interval for up to `directPollMs` —
 * viem re-checks only when the sealed block number changes, which would add up
 * to a second to every write. The first receipt from either path wins and the
 * other is cancelled (viem through an `AbortSignal`), so nothing keeps running
 * afterwards. An RPC error on one path leaves the other running until the
 * deadline.
 *
 * A speed-up (`repriced`) is the same request: its receipt is returned, and its
 * `transactionHash` is the hash to report. A `cancelled` or `replaced`
 * transaction did not do what was asked and fails with `TX_REPLACED`. For a
 * transaction this SDK signed (a private-key account), viem also gets its sender
 * and nonce, so it finds a replacement even when the node never returns the
 * original by its hash; for one a wallet signed, only the hash is known.
 *
 * A **reverted** receipt is confirmed against the sealed block before it is
 * returned: GIWA RPC nodes serve preconfirmed receipts, and the write actions turn
 * a reverted receipt into a failure. If the sealed receipt cannot be read within
 * `sealTimeoutMs`, this fails with `TX_NOT_CONFIRMED` rather than report a revert
 * that may not stand. Successful receipts are returned as they arrive;
 * {@link getReceiptInclusion} tells whether they are sealed.
 *
 * @throws {@link GIWAError} `TX_NOT_CONFIRMED` when the outcome is unknown —
 *   timeout, every lookup failing, or an unsealed revert. The transaction may
 *   still land: callers must not resend, and should look the hash up again.
 * @throws {@link GIWAError} `TX_REPLACED` when a same-nonce transaction cancelled
 *   or replaced it.
 */
export async function waitForReceipt(
  publicClient: PublicClient,
  hash: Hash,
  {
    timeoutMs = 180_000,
    sealTimeoutMs = 5_000,
    directPollMs = 10_000,
  }: { timeoutMs?: number; sealTimeoutMs?: number; directPollMs?: number } = {},
): Promise<TransactionReceipt> {
  const deadline = Date.now() + timeoutMs;
  const receipt = await firstReceipt(publicClient, hash, deadline, directPollMs, sealTimeoutMs);
  if (receipt.status !== 'reverted') return receipt;
  // One deadline for confirming the revert, shared by both lookups below.
  const sealDeadline = Date.now() + sealTimeoutMs;
  // Already from a sealed block? Then it is the answer — re-reading it would only
  // add a request that can fail (a rate limit) and turn a known revert into
  // TX_NOT_CONFIRMED.
  if ((await sealedWithin(publicClient, receipt, sealTimeoutMs)) === 'sealed') return receipt;
  // transactionHash, not hash: viem may have followed a speed-up.
  const sealed = await sealedReceipt(publicClient, receipt.transactionHash, sealDeadline - Date.now());
  if (sealed) return sealed;
  throw notConfirmed(
    receipt.transactionHash,
    'it reverted as a preconfirmation, but the sealed result could not be read',
  );
}

function notConfirmed(hash: Hash, why: string, cause?: unknown, details: Record<string, unknown> = {}): GIWAError {
  return new GIWAError({
    code: GIWAErrorCode.TX_NOT_CONFIRMED,
    message: `Transaction ${hash} was sent, but its outcome is not confirmed: ${why}. ` +
      'Do not resend — check it again with its hash.',
    details: { hash, ...details },
    cause: cause instanceof Error ? cause : undefined,
  });
}

interface Replacement {
  reason: string;
  transaction: { hash: Hash };
  transactionReceipt?: TransactionReceipt;
}

async function firstReceipt(
  publicClient: PublicClient,
  hash: Hash,
  deadline: number,
  directPollMs: number,
  sealTimeoutMs: number,
): Promise<TransactionReceipt> {
  const interval = (publicClient.chain as { experimental_preconfirmationTime?: number } | undefined)
    ?.experimental_preconfirmationTime;
  const stop = new AbortController();
  // The caller's cancellation (its transport's `fetchOptions.signal`) ends the
  // wait too: the scope below would otherwise put this wait's own signal in its
  // place on every request. Already cancelled, nothing is requested.
  const caller = callerSignal(publicClient);
  const onCallerAbort = () => stop.abort();
  if (caller?.aborted) stop.abort();
  else caller?.addEventListener('abort', onCallerAbort, { once: true });

  let replacement: Replacement | undefined;
  // Each path checks its receipt before it can win the race: a bad answer on one
  // path must not end the wait while the other may still deliver the right one.
  // A replacement counts only when its own receipt checks out — an unverified one
  // must not turn a transfer that ran into TX_REPLACED (and a resend).
  // Scoped to `stop`, so ending the wait cancels viem's own receipt requests too.
  // The waiter's `signal` only ends the wait: a lookup it already started — one
  // that viem retries after a 429's Retry-After — would still go out afterwards
  // and keep the process alive until then.
  const waiter = typeof publicClient.scope === 'function' ? publicClient.scope({ signal: stop.signal }) : publicClient;
  // A transaction this SDK signed: its sender and nonce let viem find a
  // replacement even when the node never returns the original by its hash.
  const signed = takeSignedTransaction(hash);
  const viaViem = waiter.waitForTransactionReceipt({
    hash,
    ...(signed && { replacement: signed }),
    timeout: Math.max(1, deadline - Date.now()),
    onReplaced: (info) => {
      if (isValidReceipt(info.transactionReceipt, info.transaction.hash)) replacement = info as Replacement;
    },
    signal: stop.signal,
  }).then((receipt) => {
    if (!isValidReceipt(receipt, replacement?.transaction.hash ?? hash)) {
      throw new Error('viem returned a receipt that does not belong to the transaction');
    }
    return receipt;
  });
  const paths = interval
    ? [viaViem, pollReceipt(publicClient, hash, interval, Math.min(deadline, Date.now() + directPollMs), stop.signal)]
    : [viaViem];

  let receipt: TransactionReceipt;
  try {
    receipt = await Promise.any(paths);
  } catch (error) {
    // Every path failed. The first one's error says why (viem's, when it ran out of time).
    const [first] = (error as AggregateError).errors;
    throw notConfirmed(
      hash,
      caller?.aborted
        ? 'the wait was cancelled'
        : first instanceof WaitForTransactionReceiptTimeoutError
          ? 'no receipt before the timeout'
          : 'the receipt lookup failed',
      first,
    );
  } finally {
    caller?.removeEventListener('abort', onCallerAbort);
    stop.abort();
  }

  // A replacement viem has seen wins over whatever the race produced: a
  // preconfirmed receipt of the original that arrived first is stale once a
  // same-nonce transaction has been included instead.
  if (replacement?.reason === 'repriced') {
    return checkedReceipt(replacement.transactionReceipt ?? receipt, replacement.transaction.hash, hash);
  }
  if (replacement) {
    // Only a sealed replacement stands: a preconfirmed one can still vanish and
    // the original land instead — and a caller told "replaced" would send again.
    const sealDeadline = Date.now() + sealTimeoutMs;
    const replacementHash = replacement.transaction.hash;
    const sealed = (replacement.transactionReceipt
      && (await sealedWithin(publicClient, replacement.transactionReceipt, sealTimeoutMs)) === 'sealed')
      || (await sealedReceipt(publicClient, replacementHash, sealDeadline - Date.now())) !== null;
    if (!sealed) {
      throw notConfirmed(
        hash,
        `a same-nonce transaction ${replacementHash} ${replacement.reason} it as a preconfirmation, but its sealed block could not be confirmed`,
        undefined,
        { replacementHash, reason: replacement.reason },
      );
    }
    throw new GIWAError({
      code: GIWAErrorCode.TX_REPLACED,
      message: `Transaction ${hash} was ${replacement.reason} by ${replacement.transaction.hash}; ` +
        'the original request did not run.',
      details: { hash, replacementHash: replacement.transaction.hash, reason: replacement.reason },
    });
  }
  return checkedReceipt(receipt, hash, hash);
}

/**
 * The receipt, if it is for `expected` and has a usable block hash and status.
 *
 * viem formats whatever the RPC returns; formatting is not validation. A receipt
 * for another transaction taken as this one's would report someone else's result
 * as this write's. When it does not check out, the outcome is unknown.
 */
function checkedReceipt(receipt: TransactionReceipt, expected: Hash, sent: Hash): TransactionReceipt {
  if (isValidReceipt(receipt, expected)) return receipt;
  throw notConfirmed(sent, 'the RPC returned a receipt that does not belong to it');
}

/** A formatted receipt for `expected`, with a usable block hash and status. */
export function isValidReceipt(receipt: unknown, expected: Hash): receipt is TransactionReceipt {
  const { transactionHash, blockHash, status } = (receipt ?? {}) as Record<string, unknown>;
  return isHash(transactionHash) && transactionHash.toLowerCase() === expected.toLowerCase()
    && isHash(blockHash)
    && (status === 'success' || status === 'reverted');
}

/**
 * Poll the receipt by hash until `until` or until `signal` aborts.
 *
 * Rejects when the window ends, on abort, or on an RPC error other than "not
 * found yet" — viem's waiter is still running then, so this path simply drops out.
 * An abort takes effect at once, even mid-request or mid-pause: no timer of this
 * poll outlives the wait (a pending one would keep the process alive).
 */
async function pollReceipt(
  publicClient: PublicClient,
  hash: Hash,
  interval: number,
  until: number,
  signal: AbortSignal,
): Promise<TransactionReceipt> {
  const done = () => new Error('direct receipt poll ended');
  // The chain's own receipt formatter, as getTransactionReceipt would apply it.
  const format = publicClient.chain?.formatters?.transactionReceipt?.format ?? formatTransactionReceipt;
  for (;;) {
    const remaining = until - Date.now();
    if (signal.aborted || remaining <= 0) throw done();
    // Cancelled — not just abandoned — at the end of the window or when the wait
    // is over (viem's getTransactionReceipt takes no signal).
    const raw = await requestWithin<unknown>(
      publicClient,
      { method: 'eth_getTransactionReceipt', params: [hash] },
      remaining,
      signal,
    );
    // A response that arrives after the window, or after the wait ended, does
    // not count — even if the transport ignored the cancellation.
    if (signal.aborted || Date.now() > until) throw done();
    if (raw) {
      // Formatting is not validation. A receipt for another transaction, or one
      // without a usable block hash or status, is not taken; viem keeps waiting.
      if (!isReceiptFor(raw, hash)) throw done();
      return format(raw as never, 'getTransactionReceipt') as TransactionReceipt;
    }
    if (Date.now() + interval > until) throw done();
    await sleep(interval, signal);
  }
}

const HASH_RE = /^0x[0-9a-fA-F]{64}$/;

function isHash(value: unknown): value is Hash {
  return typeof value === 'string' && HASH_RE.test(value);
}

/** Whether a raw RPC receipt is for `hash` and has the fields the callers rely on. */
function isReceiptFor(raw: unknown, hash: Hash): boolean {
  const { transactionHash, blockHash, status } = raw as Record<string, unknown>;
  return isHash(transactionHash) && transactionHash.toLowerCase() === hash.toLowerCase()
    && isHash(blockHash)
    && (status === '0x0' || status === '0x1');
}

/** The signal the caller set on its transport (`http(url, { fetchOptions: { signal } })`). */
function callerSignal(publicClient: PublicClient): AbortSignal | undefined {
  return (publicClient.transport as { fetchOptions?: { signal?: AbortSignal } }).fetchOptions?.signal;
}

/**
 * Send one RPC request that is cancelled when `ms` elapses or `signal` aborts.
 *
 * The per-request signal replaces the one a caller may have configured on the
 * HTTP transport (`http(url, { fetchOptions: { signal } })`), so that one is
 * honoured here too.
 *
 * @returns The result, or `undefined` when it was cancelled.
 */
async function requestWithin<T>(
  publicClient: PublicClient,
  args: { method: string; params?: unknown[] },
  ms: number,
  signal?: AbortSignal,
  options: { retryCount?: number } = {},
): Promise<T | undefined> {
  const caller = callerSignal(publicClient);
  const request = new AbortController();
  const cancel = () => request.abort();
  const sources = [signal, caller].filter((s): s is AbortSignal => s !== undefined);
  if (sources.some((s) => s.aborted)) return undefined;
  for (const source of sources) source.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, ms);
  try {
    return await (publicClient.request as (a: unknown, o: unknown) => Promise<T>)(args, { ...options, signal: request.signal });
  } catch (error) {
    if (request.signal.aborted) return undefined;
    throw error;
  } finally {
    clearTimeout(timer);
    for (const source of sources) source.removeEventListener('abort', cancel);
  }
}

/**
 * Poll until the receipt for `hash` comes from a sealed block.
 *
 * @returns The sealed receipt, or `null` when it could not be read within
 *   `timeoutMs` or the RPC failed.
 */
/**
 * `getReceiptInclusion` within `ms`: cancelled at the deadline, and bounded even if
 * the transport ignores the cancellation.
 *
 * @returns The inclusion, or `null` when it failed or ran out of time.
 */
export async function sealedWithin(
  publicClient: PublicClient,
  receipt: { blockHash: Hash },
  ms: number,
): Promise<Exclude<TransactionInclusion, 'pending'> | null> {
  const stop = new AbortController();
  try {
    const inclusion = await withDeadline(
      getReceiptInclusion({ publicClient }, receipt, { signal: stop.signal }).catch(() => null),
      ms,
    );
    return inclusion ?? null;
  } finally {
    stop.abort();
  }
}

export async function sealedReceipt(
  publicClient: Client,
  hash: Hash,
  timeoutMs: number,
): Promise<TransactionReceipt | null> {
  const deadline = Date.now() + timeoutMs;
  // Every lookup runs under one signal, aborted at the deadline: a lookup viem
  // retries after a 429's Retry-After would otherwise go out after this has
  // given up. The caller's own cancellation stops it too.
  const stop = new AbortController();
  const caller = callerSignal(publicClient as PublicClient);
  const onCallerAbort = () => stop.abort();
  if (caller?.aborted) stop.abort();
  else caller?.addEventListener('abort', onCallerAbort, { once: true });
  const scoped = typeof publicClient.scope === 'function' ? publicClient.scope({ signal: stop.signal }) : publicClient;
  const attempt = async (): Promise<TransactionReceipt | null> => {
    // getAction: the client's own getTransactionReceipt when it has one (including
    // one an .extend() replaced), else viem's — so a plain Client, as a bundler's
    // execution client can be, works too.
    const receipt = await getAction(scoped, getTransactionReceipt, 'getTransactionReceipt')({ hash });
    // Checked before its block is: a sealed receipt of another transaction is no
    // answer for this one.
    if (!isValidReceipt(receipt, hash)) throw new Error('the RPC returned a receipt for another transaction');
    const inclusion = await getReceiptInclusion({ publicClient: scoped as PublicClient }, receipt, { signal: stop.signal });
    return inclusion === 'sealed' ? receipt : null;
  };
  try {
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0 || stop.signal.aborted) return null;
      let sealed: TransactionReceipt | null | undefined;
      try {
        sealed = await withDeadline(attempt(), remaining);
      } catch (error) {
        // Not found: the receipt moved to the sealed block and is not served yet.
        // Anything else will not fix itself within a few seconds.
        if (!(error instanceof TransactionReceiptNotFoundError)) return null;
        sealed = null;
      }
      if (sealed === undefined) return null;
      if (sealed) return sealed;
      await sleep(Math.min(SEAL_POLL_MS, deadline - Date.now()), stop.signal);
    }
  } finally {
    caller?.removeEventListener('abort', onCallerAbort);
    stop.abort();
  }
}

const SEAL_POLL_MS = 250;

/**
 * Wait `ms`, or less if `signal` aborts meanwhile; the timer is cleared either way.
 * Callers check `signal.aborted` before sleeping.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const onAbort = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Resolve with the promise's value, or undefined if `ms` elapses first. The timer
 * is cleared either way. The underlying request is not cancelled; its late result
 * is ignored.
 */
export async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cutoff = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  // A late rejection of the abandoned request must not surface as unhandled.
  promise.catch(() => {});
  try {
    return await Promise.race([promise, cutoff]);
  } finally {
    clearTimeout(timer);
  }
}
