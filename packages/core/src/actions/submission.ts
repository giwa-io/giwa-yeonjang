import { BaseError, ChainDisconnectedError, HttpRequestError, ProviderDisconnectedError, RpcRequestError, SocketClosedError, TimeoutError, UnknownRpcError, WebSocketRequestError, concatHex, fromRlp, isHex, keccak256, toRlp } from 'viem';
import type { Address, Hash, Transport } from 'viem';
import { formatUserOperation, getUserOperationHash } from 'viem/account-abstraction';
import type { EntryPointVersion, RpcUserOperation } from 'viem/account-abstraction';

import { causeChain, walkCauses } from '../errors/cause-chain';
import { isDomException } from '../errors/dom-exception';
import { GIWAError } from '../errors/giwa-error';
import { GIWAErrorCode } from '../errors/types';

/**
 * The requests that hand a transaction or UserOperation over —
 * `wallet_sendTransaction` included: viem falls back to it for a JSON-RPC account
 * whose wallet does not support `eth_sendTransaction`.
 */
const SUBMIT_METHOD_NAMES = ['eth_sendRawTransaction', 'eth_sendTransaction', 'wallet_sendTransaction', 'eth_sendUserOperation'];
const SUBMIT_METHODS = new Set(SUBMIT_METHOD_NAMES);
/**
 * Node answers meaning "I already have this one" — it was accepted before
 * (`already known`, `Transaction with the same hash was already imported.`, …).
 * The whole message must be one of them: the phrase inside another message is
 * not the answer (`unknown transaction`, `A different transaction with the same
 * nonce was already imported`, a revert reason quoting it).
 */
const ALREADY_ACCEPTED = /^(?:already known|known transaction(?::\s*0x[0-9a-f]+)?|transaction already imported|transaction with the same hash was already imported|already (?:in|exists in) (?:the )?(?:mem)?pool)\.?$/i;
/**
 * ERC-4337 bundler errors (ERC-7769: `-32500` validation rejected, `-32501`
 * paymaster rejected, … `-32521` execution reverted) to `eth_sendUserOperation`:
 * the bundler ran the UserOperation and said no, whatever the reason text says.
 * Only there — to any other method these codes mean nothing in particular.
 */
const isBundlerCode = (code: number) => code <= -32500 && code >= -32599;

/**
 * The request an error was for: its methods, and whether it was a batch. viem
 * keeps the request as a field on HttpRequestError, and as the `Request body:`
 * line of the meta messages on RpcRequestError and TimeoutError — not read from
 * `message`, which also holds the server's own text.
 */
function requestOf(error: HttpRequestError | RpcRequestError | TimeoutError): { methods: string[]; batch: boolean; bodies: unknown[] } {
  let body: unknown;
  if (error instanceof HttpRequestError) {
    body = error.body;
  } else {
    const line = error.metaMessages?.find((m) => m.startsWith('Request body: '));
    try {
      body = line ? JSON.parse(line.slice('Request body: '.length)) : undefined;
    } catch {
      body = undefined;
    }
  }
  const bodies = Array.isArray(body) ? body : [body];
  const methods = bodies
    .map((b) => (b as { method?: unknown } | null | undefined)?.method)
    .filter((m): m is string => typeof m === 'string');
  return { methods, batch: Array.isArray(body), bodies };
}

const isSubmission = (methods: string[]) => methods.some((m) => SUBMIT_METHODS.has(m));

/**
 * Whether `error` means the submission went out but its answer never came back.
 *
 * Then the node or bundler may have accepted it: a timeout, a dropped connection,
 * or a 5xx from a gateway in front of it — even one that carries a JSON-RPC error
 * body. So may an answer that says it already has the transaction
 * (`already known`). None of these is a failure; reporting one as such would make
 * a caller that retries send it twice. Any other JSON-RPC error (the server
 * answered "no") or an HTTP 4xx (refused before processing, e.g. a rate limit) is
 * a real rejection, as is a failure in any request before submission (gas
 * estimation, nonce).
 *
 * @param what What was submitted. A bundler error code (`-325xx`) is a rejection
 *   only for a UserOperation, and only from an answer viem attributed to that
 *   request: one sent alone, or a batch reply matched to it by id (viem then
 *   records just that request). A non-2xx answer to a batch (`http({ batch: true
 *   })`, even of one request) comes as one error for the whole batch, with the
 *   batch as its body and the reply's id dropped — it cannot be pinned to this
 *   request, so a 5xx there stays "may have been accepted" for every call in it,
 *   even one that was only estimating gas: reading a lost submission as a
 *   failure could send it twice.
 */
export function submissionAnswerLost(error: unknown, what: 'transaction' | 'UserOperation' = 'transaction'): boolean {
  // The guard saw this request's answer lost (or "already known").
  if (causeChain(error).some((e) => e instanceof SubmissionAnswerLostError || e instanceof WalletAlreadyHasTransactionError)) return true;
  for (const current of causeChain(error)) {
    if (current instanceof RpcRequestError) {
      const { methods, batch } = requestOf(current);
      if (!isSubmission(methods)) return false;
      const bundlerAnswer = what === 'UserOperation' && !batch && methods[0] === 'eth_sendUserOperation';
      if (bundlerAnswer && isBundlerCode(current.code)) return false;
      if ((current.status ?? 0) >= 500) return true;
      return ALREADY_ACCEPTED.test((current.details ?? '').trim());
    }
    if (current instanceof TimeoutError) return isSubmission(requestOf(current).methods);
    if (current instanceof HttpRequestError) {
      if (!isSubmission(requestOf(current).methods)) return false;
      return current.status === undefined || current.status >= 500;
    }
  }
  return false;
}

/**
 * Whether a wallet's error leaves open that it handed the transaction over.
 *
 * For a JSON-RPC account (a browser wallet behind an EIP-1193 / `custom()`
 * transport) viem sends only the chain-id check and the submission itself, and
 * the provider's errors carry no request body. A provider that disconnected
 * (4900, 4901), said it already has it ({@link WalletAlreadyHasTransactionError}),
 * closed its WebSocket, timed out, lost the network, or was aborted while waiting (a DOMException
 * TimeoutError or NetworkError), or failed with no code of its own (viem's
 * UnknownRpcError around it — a dropped connection) may have sent it. An
 * explicit answer is not that: the user rejecting it (4001), an unauthorized or
 * unsupported request, or any JSON-RPC error with its own code. A DOMException's
 * numeric `code` is its legacy error number, not a JSON-RPC code.
 */
function walletAnswerLost(error: unknown): boolean {
  const chain = causeChain(error);
  if (chain.some((e) => e instanceof WalletAlreadyHasTransactionError || e instanceof SubmissionAnswerLostError)) return true;
  return answerLost(error);
}

/**
 * Whether a provider's error (no request body to go by) leaves the answer to the
 * request unknown — see {@link walletAnswerLost}.
 */
function answerLost(error: unknown): boolean {
  const chain = causeChain(error);
  // An explicit refusal decides before anything under it: the user rejecting it
  // (4001), an unauthorized (4100) or unsupported (4200) request.
  if (chain.some((e) => !isDomException(e) && [4001, 4100, 4200].includes((e as { code?: unknown }).code as number))) return false;
  if (chain.some((e) => e instanceof ProviderDisconnectedError || e instanceof ChainDisconnectedError)) return true;
  // A WebSocket that closed, or failed the request, before its answer arrived
  // (viem passes these through as they are, not as an UnknownRpcError).
  if (chain.some((e) => e instanceof SocketClosedError || e instanceof WebSocketRequestError)) return true;
  // The wait for the wallet's answer timed out, lost the network, or was aborted.
  if (chain.some((e) => (isDomException(e) && (e.name === 'TimeoutError' || e.name === 'NetworkError'))
    || (e as { name?: unknown }).name === 'AbortError')) return true;
  const unknown = chain.find((e) => e instanceof UnknownRpcError);
  if (!unknown) return false;
  return !chain.some((e) => e !== unknown && !isDomException(e) && typeof (e as { code?: unknown }).code === 'number');
}

/** The wallet methods that hand a transaction over. */
/** The requests that hand a transaction over, as a guarded transport sees them. */
const GUARDED_SUBMIT_METHODS = new Set(['eth_sendRawTransaction', 'eth_sendTransaction', 'wallet_sendTransaction']);

/**
 * A submission request failed without an answer to go by (a dropped connection,
 * a timeout, a provider error with no code of its own). Raised by the guard in
 * place of that request's error — a fresh object for that request, so it says
 * which request failed whatever objects the provider reuses: errors over a
 * `custom()` transport carry no request body to tell otherwise.
 */
export class SubmissionAnswerLostError extends BaseError {
  /** The transaction's hash, when the request carried it signed (`eth_sendRawTransaction`). */
  readonly hash?: Hash;
  constructor({ method, cause, hash }: { method: string; cause: Error; hash?: Hash }) {
    super(`The answer to ${method} was lost.`, { cause, name: 'SubmissionAnswerLostError' });
    this.hash = hash;
  }
}

/**
 * A wallet answered a submission with "I already have this one". Raised in place
 * of the wallet's own error so that viem does not retry the submission as
 * `wallet_sendTransaction` (it does for an invalid-input error, which is how
 * `-32000 already known` arrives) — that would hand the wallet the transaction a
 * second time.
 */
export class WalletAlreadyHasTransactionError extends BaseError {
  /** The transaction's hash, when the request carried it signed (`eth_sendRawTransaction`). */
  readonly hash?: Hash;
  constructor({ cause, hash }: { cause: Error; hash?: Hash }) {
    super('The wallet reported it already has this transaction.', { cause, name: 'WalletAlreadyHasTransactionError' });
    this.hash = hash;
  }
}

/** The hash of a signed transaction handed over as `eth_sendRawTransaction`'s parameter. */
function signedHash(method: unknown, params: unknown): Hash | undefined {
  const raw = Array.isArray(params) ? params[0] : undefined;
  return method === 'eth_sendRawTransaction' ? signedTransactionHash(raw) : undefined;
}

/**
 * The hash of a signed transaction as sent to `eth_sendRawTransaction`. An
 * EIP-4844 transaction is sent in its network form, `0x03 || rlp([body, blobs,
 * commitments, proofs])`: its hash is that of `0x03 || rlp(body)`, without the
 * sidecar. Undefined for anything that is not hex.
 */
export function signedTransactionHash(raw: unknown): Hash | undefined {
  if (typeof raw !== 'string' || !isHex(raw) || raw.length <= 2) return undefined;
  if (raw.slice(0, 4).toLowerCase() === '0x03') {
    try {
      const fields = fromRlp(`0x${raw.slice(4)}`);
      if (Array.isArray(fields[0])) return keccak256(concatHex(['0x03', toRlp(fields[0])]));
    } catch {
      // Not RLP: hashed as sent.
    }
  }
  return keccak256(raw);
}

/**
 * A submission's answer must be the transaction's hash — for a signed one, the
 * hash of what was sent. Anything else (`result: null`, another hash) says
 * nothing about whether it was taken: the answer counts as lost, with the hash
 * of the signed transaction when there is one.
 */
export function checkSubmissionAnswer(method: string, params: unknown, answer: unknown): void {
  const signed = signedHash(method, params);
  const valid = typeof answer === 'string' && /^0x[0-9a-fA-F]{64}$/.test(answer)
    && (!signed || answer.toLowerCase() === signed.toLowerCase());
  if (valid) return;
  throw new SubmissionAnswerLostError({
    method,
    cause: new Error(`The answer to ${method} is not ${signed ? 'the hash of the signed transaction' : 'a transaction hash'}.`),
    hash: signed,
  });
}

/**
 * The hash of the transaction whose submission's answer was lost, when the
 * request carried it signed: the guard records it, and viem keeps the request
 * on HTTP errors. Only from a request that submitted just that one.
 */
function lostSubmissionHash(error: unknown): Hash | undefined {
  for (const e of causeChain(error)) {
    if (e instanceof SubmissionAnswerLostError || e instanceof WalletAlreadyHasTransactionError) {
      if (e.hash) return e.hash;
    } else if (e instanceof RpcRequestError || e instanceof TimeoutError || e instanceof HttpRequestError) {
      const { bodies } = requestOf(e);
      const hashes = bodies.map((b) => signedHash((b as { method?: unknown })?.method, (b as { params?: unknown })?.params));
      return bodies.length === 1 ? hashes[0] : undefined;
    }
  }
  return undefined;
}

/**
 * Whether a wallet's error is an "I already have this one" — also when the
 * wallet nests the node's answer, as MetaMask does (`-32603` with
 * `data.originalError: { code: -32000, message: 'already known' }`).
 */
const saysAlreadyAccepted = (error: unknown) => {
  const queue: unknown[] = [error];
  for (let i = 0; i < queue.length && i < 16; i++) {
    const e = queue[i] as { message?: unknown; details?: unknown; cause?: unknown; data?: { originalError?: unknown } } | null;
    if (!e || typeof e !== 'object') continue;
    if ([e.message, e.details].some((text) => typeof text === 'string' && ALREADY_ACCEPTED.test(text.trim()))) return true;
    queue.push(e.cause, e.data?.originalError);
  }
  return false;
};

/**
 * A browser wallet's transport, with its "already known" answers to a submission
 * turned into {@link WalletAlreadyHasTransactionError}: the submission stops
 * there, and is reported as unconfirmed instead of failed.
 */
export function guardWalletSubmissions(transport: Transport, { refuseFallback = true }: { refuseFallback?: boolean } = {}): Transport {
  return (config) => {
    // Checked on the transport viem builds for the wallet client (with its
    // account), not a probe: a fallback hands a failed submission to the next
    // transport — after the wallet answered "already known", that is a second
    // submission — and this guard sees only the last transport's answer.
    const inner = transport(config);
    if (refuseFallback && inner.config.type === 'fallback') {
      throw new GIWAError({
        code: GIWAErrorCode.CLIENT_MISSING_TRANSPORT,
        message:
          "A json-rpc account needs its wallet's own transport (e.g. custom(window.ethereum)), not a fallback: " +
          'a fallback would pass a transaction the wallet already took on to another transport.',
      });
    }
    // A private-key account may read through a fallback, but its signed
    // transaction goes to the fallback's first transport only. A fallback hands
    // a failed submission on to the next transport, whose answer (`nonce too
    // low`, once the first one has it) then stands for both — and hides whether
    // the first one took it.
    // A fallback nested first in another is followed down: the transaction goes
    // to one RPC, never on to a next one.
    let submitter: Pick<typeof inner, 'config' | 'request' | 'value'> = inner;
    while (submitter.config.type === 'fallback') {
      const first = (submitter.value as { transports?: Array<typeof submitter> } | undefined)?.transports?.[0];
      if (!first) break;
      submitter = first;
    }
    return {
      ...inner,
      request: (async (args, options) => {
        const submission = GUARDED_SUBMIT_METHODS.has(args.method);
        let answer: unknown;
        try {
          answer = await (submission ? submitter : inner).request(args, options);
        } catch (error) {
          const hash = submission ? signedHash(args.method, args.params) : undefined;
          if (submission && error instanceof Error && saysAlreadyAccepted(error)) {
            throw new WalletAlreadyHasTransactionError({ cause: error, hash });
          }
          if (submission && error instanceof Error && answerLost(error)) {
            throw new SubmissionAnswerLostError({ method: args.method, cause: error, hash });
          }
          throw error;
        }
        if (submission) checkSubmissionAnswer(args.method, args.params, answer);
        return answer;
      }) as typeof inner.request,
    };
  };
}

/**
 * Run a submission; if its answer was lost, fail with `TX_NOT_CONFIRMED` instead
 * of the caller's failure code. The answer would have carried the hash: it is in
 * `details.hash` only when this SDK signed the transaction (its hash follows
 * from the signed bytes); otherwise the message says how to check instead.
 *
 * @param client The sending client. For a JSON-RPC (wallet) account, a provider
 *   error without an explicit answer also counts as lost (see
 *   {@link walletAnswerLost}) — also one from viem's chain-id check before the
 *   submission: viem's errors do not say which request failed, and every way of
 *   telling the two apart from outside viem broke on concurrent calls, reused
 *   error objects, delegated or copied clients. Waiting on a transaction that was
 *   not sent only shows nothing; resending one that was can run it twice.
 */
export async function submit<T>(
  send: () => Promise<T>,
  what: 'transaction' | 'UserOperation',
  client?: SubmittingClient,
): Promise<T> {
  try {
    return await send();
  } catch (error) {
    const wallet = what === 'transaction' && client?.account?.type === 'json-rpc';
    // A cause chain too deep to read to its end cannot rule a lost answer out.
    const unreadable = walkCauses(error).truncated;
    if (!unreadable && !submissionAnswerLost(error, what) && !(wallet && walletAnswerLost(error))) throw error;
    // Known when this SDK signed it: the request carried the signed transaction,
    // or the UserOperation (whose hash needs the chain and EntryPoint version).
    const hash = what === 'transaction' ? lostSubmissionHash(error) : undefined;
    const userOpHash = what === 'UserOperation' ? lostUserOperationHash(error, client) : undefined;
    throw new GIWAError({
      code: GIWAErrorCode.TX_NOT_CONFIRMED,
      message: `${hash ? `Transaction ${hash}` : userOpHash ? `UserOperation ${userOpHash}` : `The ${what}`} may have been accepted, but that could not be confirmed (no answer came ` +
        'back, or the node reported it already has it). Do not call this again yet: the account\'s nonce ' +
        'and recent transactions cannot prove it was not accepted — an accepted one can take a while to ' +
        'appear — and a new call picks a new nonce, so both could run. Wait until the outcome of this one ' +
        'is visible before deciding to send again.' +
        (hash ? ' Look it up by its hash (details.hash): its receipt, once there, says what happened.' : '') +
        (userOpHash
          ? ' Look it up by details.userOpHash (eth_getUserOperationReceipt on the bundler, then its bundle): ' +
            'that says whether it was taken and what it did.'
          : '') +
        (wallet
          ? ' With a browser wallet this can also come from its checks before sending (the chain id), which ' +
            'cannot be told apart here. If you approved this transaction in the wallet, treat it as sent and ' +
            'follow it by its hash in the wallet\'s activity. Send again only if the wallet itself says this ' +
            'request ended before it was sent (rejected, or failed before sending). No approval prompt yet, or ' +
            'nothing in the activity, is not proof: the request can still be waiting in the wallet.'
          : ''),
      ...(hash && { details: { hash } }),
      ...(userOpHash && { details: { userOpHash } }),
      cause: error instanceof Error ? error : undefined,
    });
  }
}

/** EntryPoint v0.9's marker after a paymaster signature carried in `paymasterData`. */
const PAYMASTER_SIGNATURE_MAGIC = '22e325a297439656';

/**
 * A v0.9 UserOperation whose paymaster signature rides at the end of
 * `paymasterData` (`… || signature || uint16 length || magic`), with the signature
 * moved to its own `paymasterSignature` field. Both forms pack to the same
 * operation and the same hash — the signature is not part of it — but viem
 * hashes the inline form with the signature bytes in it.
 */
function splitPaymasterSignature(operation: unknown): unknown {
  const op = operation as { paymasterData?: unknown; paymasterSignature?: unknown } | null;
  const data = op?.paymasterData;
  if (!op || op.paymasterSignature !== undefined || typeof data !== 'string' || !isHex(data)) return operation;
  const hex = data.slice(2);
  // 2 bytes of length and 8 of magic, after the signature.
  if (hex.length < 20 || hex.slice(-16).toLowerCase() !== PAYMASTER_SIGNATURE_MAGIC) return operation;
  const length = parseInt(hex.slice(-20, -16), 16) * 2;
  const end = hex.length - 20;
  if (end < length) return operation;
  return { ...op, paymasterData: `0x${hex.slice(0, end - length)}`, paymasterSignature: `0x${hex.slice(end - length, end)}` };
}

/** What {@link submit} reads from the sending client. */
type SubmittingClient = {
  account?: { type?: string; entryPoint?: { address?: unknown; version?: unknown } };
  chain?: { id?: number };
};

/**
 * The hash of the UserOperation whose submission's answer was lost, from the
 * request viem recorded (`eth_sendUserOperation`, the operation and its
 * EntryPoint) with the client's chain and EntryPoint version — the hash the
 * bundler would have answered with. Undefined when any of it is missing, or the
 * EntryPoint in the request is not the account's.
 */
function lostUserOperationHash(error: unknown, client?: SubmittingClient): Hash | undefined {
  const chainId = client?.chain?.id;
  const entryPoint = client?.account?.entryPoint;
  if (typeof chainId !== 'number' || typeof entryPoint?.address !== 'string' || typeof entryPoint.version !== 'string') {
    return undefined;
  }
  for (const e of causeChain(error)) {
    if (!(e instanceof RpcRequestError || e instanceof TimeoutError || e instanceof HttpRequestError)) continue;
    const { bodies } = requestOf(e);
    if (bodies.length !== 1) return undefined;
    const { method, params } = (bodies[0] ?? {}) as { method?: unknown; params?: unknown };
    if (method !== 'eth_sendUserOperation' || !Array.isArray(params)) return undefined;
    const [operation, entryPointAddress] = params as [unknown, unknown];
    if (typeof entryPointAddress !== 'string' || entryPointAddress.toLowerCase() !== entryPoint.address.toLowerCase()) {
      return undefined;
    }
    try {
      const sent = entryPoint.version === '0.9' ? splitPaymasterSignature(operation) : operation;
      return getUserOperationHash({
        chainId,
        entryPointAddress: entryPointAddress as Address,
        entryPointVersion: entryPoint.version as EntryPointVersion,
        userOperation: formatUserOperation(sent as RpcUserOperation) as never,
      });
    } catch {
      return undefined;
    }
  }
  return undefined;
}
