import type { DecodedError, FailureType, GasAnalysis, TraceUnavailableReason } from './types';
import { MAX_TX_GAS_LIMIT, PANIC_CODE_MESSAGES, WELL_KNOWN_ERROR_SUGGESTIONS } from './constants';

export interface GenerateSuggestionParams {
  failureType: FailureType;
  decodedError: DecodedError | null;
  reason: string | null;
  gasAnalysis: GasAnalysis;
  /**
   * Whether the per-transaction gas cap (EIP-7825) applies to a retry of this
   * transaction. False for deposit transactions, which are exempt.
   * @default true
   */
  gasCapApplies?: boolean;
  /**
   * What is known of a revert's data when it did not decode: `'undecoded'` data
   * an ABI could decode, `'empty'` none returned, `'unknown'` it could not be
   * read, `'not-a-revert'` the call stopped another way (the trace's error).
   * Without it, an undecoded revert is taken as `'undecoded'`.
   */
  revertDataState?: 'undecoded' | 'too-short' | 'empty' | 'unknown' | 'not-a-revert' | null;
  /**
   * Where the decoded error came from. From a `'replay'` (the state after the
   * block) the suggestion says so: the transaction itself may have failed
   * differently.
   */
  reasonSource?: 'trace' | 'replay' | null;
  /** Whether the trace came back (with or without revert data). */
  traceFetched?: boolean;
  /** Why the trace did not come back, when it did not. */
  traceUnavailableReason?: TraceUnavailableReason | null;
  /** What the replay showed: what to say of a reason it could not give. */
  replayOutcome?: 'reverted' | 'no-data' | 'not-reverted' | 'unread' | null;
}

/**
 * What to do about the trace, which shows the transaction's own execution: it
 * came back without the top-level output (another RPC would not help), it was
 * rate limited (retry), not served (another RPC), or failed (retry).
 */
function traceAdvice(traceFetched: boolean | undefined, why: TraceUnavailableReason | null | undefined): string {
  if (traceFetched) return "The trace came back without the top-level call's output, so it cannot say either.";
  if (why === 'rate-limited') return "The trace was rate limited: retry later — it shows the transaction's own execution.";
  if (why === 'unverified') {
    return 'The trace came back, but checking that the transaction is still in its block (a receipt re-read) failed: retry later.';
  }
  if (why === 'unsupported') {
    return "This RPC does not serve debug_traceTransaction: diagnose through one that does — its trace shows the transaction's own execution.";
  }
  return "The trace failed: retry later — it shows the transaction's own execution.";
}

/**
 * Generate an actionable suggestion string for a diagnosed transaction.
 *
 * Always returns a non-empty string, covering every failure type.
 */
export function generateSuggestion(params: GenerateSuggestionParams): string {
  const {
    failureType, decodedError, gasAnalysis, gasCapApplies = true, revertDataState, reasonSource, traceFetched,
    traceUnavailableReason, replayOutcome,
  } = params;

  // Success
  if (failureType === null) {
    return 'Transaction succeeded.';
  }

  // Out-of-gas
  //
  // Since Karst a transaction cannot ask for more than MAX_TX_GAS_LIMIT. When the
  // limit was already at the cap, "increase the gas limit" is advice that cannot
  // be followed — the work has to shrink instead.
  //
  // The advice is for a retry sent now, so it is the cap in force today that
  // matters, not whether the original transaction predates Karst. Deposit
  // transactions are exempt from the cap and keep the plain advice.
  if (failureType === 'out-of-gas') {
    const used = `used ${gasAnalysis.gasUsagePercent.toFixed(2)}% of ${gasAnalysis.gasLimit.toString()} gas limit`;
    if (!gasCapApplies) {
      return `Transaction ran out of gas (${used}). Increase the gas limit.`;
    }
    if (gasAnalysis.gasLimit >= MAX_TX_GAS_LIMIT) {
      return `Transaction ran out of gas (${used}) at the per-transaction cap of ${MAX_TX_GAS_LIMIT.toString()}. ` +
        'The limit cannot be raised further — split the work across smaller transactions or reduce the computation per call.';
    }
    return `Transaction ran out of gas (${used}). Increase the gas limit (at most ${MAX_TX_GAS_LIMIT.toString()} per transaction).`;
  }

  // Revert with decoded error
  if (failureType === 'revert' && decodedError) {
    const suggestion = formatRevertSuggestion(decodedError);
    return reasonSource === 'replay'
      ? `Seen in a replay on the state after its block, not in the transaction's own execution: ${suggestion} ` +
        traceAdvice(traceFetched, traceUnavailableReason)
      : suggestion;
  }

  // Revert without decoded error. An ABI helps only with data that did not decode.
  if (failureType === 'revert' && revertDataState === 'empty') {
    return 'Transaction reverted without revert data: the contract gave no reason, so an ABI would not help. ' +
      "Check the call's preconditions (permissions, state, arguments).";
  }
  if (failureType === 'revert' && revertDataState === 'unknown') {
    // A replay pinned to the block reads the same state every time: only one
    // that failed to run is worth repeating.
    const replay = replayOutcome === 'not-reverted'
      ? 'Replayed on the state after its block, the call does not fail, so the reason cannot be reproduced there.'
      : replayOutcome === 'no-data'
        ? 'Replayed on the state after its block, the call reverted without revert data.'
        : replayOutcome === 'unread'
          ? 'The replay failed — retry later: that can be a passing reason (a rate limit).'
          // Not replayed: a contract creation has no address to call.
          : 'A contract creation cannot be replayed (there is no address to call).';
    return `The revert reason could not be read. ${replay} ${traceAdvice(traceFetched, traceUnavailableReason)}`;
  }
  if (failureType === 'revert' && revertDataState === 'not-a-revert') {
    return `Execution stopped with "${params.reason}", not a revert with an error to decode. ` +
      'Check the contract code path the call takes.';
  }
  // Undecoded data keeps its source too: from a replay it is a clue from the
  // state after the block, not the transaction's own execution.
  const replayed = reasonSource === 'replay'
    ? ` Seen in a replay on the state after its block, not in the transaction's own execution. ${traceAdvice(traceFetched, traceUnavailableReason)}`
    : '';
  if (failureType === 'revert' && revertDataState === 'too-short') {
    return `The revert data is shorter than an error selector (4 bytes), so no ABI can decode it.${replayed}`;
  }
  if (failureType === 'revert') {
    return `Transaction reverted but the error could not be decoded. Provide the contract ABI with --abi for detailed diagnosis.${replayed}`;
  }

  // TODO: nonce-error and insufficient-funds are reserved for future detection logic.
  // Currently unreachable — diagnoseTransaction does not assign these failureTypes yet.
  if (failureType === 'nonce-error') {
    return 'Transaction nonce mismatch. Reset the nonce or wait for pending transactions to confirm.';
  }
  if (failureType === 'insufficient-funds') {
    return 'Insufficient ETH for gas + value. Fund the sender account.';
  }

  // Unknown
  return 'Transaction failed. Provide the contract ABI with --abi for detailed diagnosis.';
}

/**
 * Format a suggestion from decoded revert error information.
 */
function formatRevertSuggestion(decoded: DecodedError): string {
  const { errorName, args } = decoded;

  // Error(string) — standard revert reason
  if (errorName === 'Error' && args && args.length > 0) {
    return `Contract reverted: '${args[0]}'. Verify caller permissions and input values.`;
  }

  // Panic(uint256) — Solidity panic codes
  if (errorName === 'Panic' && args && args.length > 0) {
    const code = Number(args[0]);
    const message = PANIC_CODE_MESSAGES[code] ?? `Unknown panic code (${code})`;
    return `Solidity panic: ${message}. Review the contract logic.`;
  }

  // Well-known custom errors (OpenZeppelin, ERC standards)
  const knownSuggestion = WELL_KNOWN_ERROR_SUGGESTIONS[errorName];
  if (knownSuggestion) {
    return knownSuggestion;
  }

  // Unknown custom error — include name and args
  const formattedArgs = args ? args.map(String).join(', ') : '';
  return `Contract reverted with ${errorName}(${formattedArgs}). Check the contract documentation.`;
}
