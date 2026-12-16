import type { Address, Abi, Hash, Hex } from 'viem';

import type { TransactionInfo } from '../transaction/types';

/**
 * Failure classification for diagnosed transactions.
 * - `null` means the transaction succeeded (no failure).
 *
 * `nonce-error` and `insufficient-funds` are declared but not yet assigned:
 * `diagnoseTransaction` currently returns only `revert`, `out-of-gas`, and `unknown`.
 * Match on them if you want to be forward-compatible, but do not expect them today.
 */
export type FailureType =
  | 'revert'
  | 'out-of-gas'
  | 'nonce-error'
  | 'insufficient-funds'
  | 'unknown'
  | null;

/**
 * Decoded error information from revert data.
 */
export interface DecodedError {
  errorName: string;
  args: readonly unknown[] | undefined;
}

/**
 * Gas usage analysis including OP Stack L1 data fee.
 */
export interface GasAnalysis {
  gasLimit: bigint;
  gasUsed: bigint;
  /** Percentage of gas limit consumed (0-100, two decimal places). */
  gasUsagePercent: number;
  /**
   * Whether the transaction ran out of gas. From `diagnoseTransaction`, the
   * execution trace decides when it has a top-level error: `out of gas` is true,
   * any other (an explicit REVERT, an invalid opcode) is false — even when all
   * the gas was used. Without one, it is the heuristic: reverted AND gasUsed
   * equals gasLimit. Never true for a successful transaction, however much gas it
   * used.
   */
  isOutOfGas: boolean;
  effectiveGasPrice: bigint | null;
  /**
   * OP Stack L1 data fee, from the receipt. When the receipt has none: `0n` for a
   * deposit transaction (type `0x7e`), which pays no L1 data fee, and `null` —
   * unknown, not zero — for any other transaction.
   */
  l1Fee: bigint | null;
  /**
   * OP Stack operator fee, read from the GasPriceOracle at the transaction's
   * block. `0n` for a deposit transaction, which pays none; `null` if it could
   * not be read. Currently 0 on GIWA.
   */
  operatorFee: bigint | null;
  /**
   * L2 execution fee + `l1Fee` + `operatorFee`: what this L2 transaction was
   * charged, counting only the components that are known — a lower bound when one
   * of them is `null`. For a deposit, the gas paid to submit it is on the L1
   * transaction and is not included.
   */
  totalCostWei: bigint;
  totalCostEth: string;
}

/**
 * A single call in a flattened execution trace.
 */
export interface TraceCall {
  type: string;
  from: Address;
  to: Address | null;
  gasUsed: bigint;
  /** 0-based depth in the call tree. */
  depth: number;
  error?: string;
  revertReason?: string;
}

/**
 * Why an execution trace is missing.
 * - `rate-limited`: the RPC refused the call for load — retry later
 * - `unsupported`: the RPC does not serve `debug_traceTransaction` — use another RPC
 * - `failed`: any other error
 * - `unverified`: the trace came back but was left out — the check that the
 *   transaction is still in its block (a receipt re-read) failed, or its
 *   top-level frame is not this transaction's (another sender, recipient or
 *   input). Still a normal diagnosis; retry for the trace
 */
export type TraceUnavailableReason = 'rate-limited' | 'unsupported' | 'failed' | 'unverified';

/**
 * Full diagnosis result attached to a transaction.
 */
export interface DiagnosisResult {
  failureType: FailureType;
  reason: string | null;
  /**
   * Where `reason` came from: `'trace'`, the transaction's own execution, or
   * `'replay'`, an `eth_call` of it on the state after its block — which a later
   * transaction in the block can have changed, so the original execution may
   * have failed differently. Null when there is no reason to source (success,
   * or a reason that could not be read).
   */
  reasonSource: 'trace' | 'replay' | null;
  decodedError: DecodedError | null;
  gasAnalysis: GasAnalysis;
  trace: TraceCall[] | null;
  /**
   * Why `trace` is null for a reverted transaction; null when the trace was
   * fetched or not needed (successful transactions are not traced).
   */
  traceUnavailableReason: TraceUnavailableReason | null;
  suggestion: string;
}

/**
 * A transaction enriched with diagnostic information.
 */
export type DiagnosedTransaction = TransactionInfo & {
  diagnosis: DiagnosisResult;
};

/**
 * Parameters for the diagnoseTransaction function.
 */
export interface DiagnoseTransactionParams {
  hash: Hash;
  abi?: Abi;
}
