import { formatEther, formatGwei } from 'viem';
import type {
  DiagnosedTransaction,
  DiagnosisResult,
  GasAnalysis,
  TraceCall,
  TraceUnavailableReason,
} from '@giwa-io/core';
import { printSection, printField } from './tx-display';
import { sanitizeForTerminal } from './sanitize';

// ── Section printers ─────────────────────────────────────────────────────────

function printTxSummary(result: DiagnosedTransaction): void {
  const statusText =
    result.status === 'success'
      ? '✅ success'
      : result.status === 'reverted'
        ? '❌ reverted'
        : '⏳ pending';

  printSection('📋 Transaction');
  printField('hash', result.hash);
  printField('from', result.from);
  printField('to', result.to ?? '(contract creation)');
  printField('status', statusText);
  if (result.decodedCall) {
    printField('function', result.decodedCall.functionName);
  }
}

function printDiagnosis(diagnosis: DiagnosisResult): void {
  printSection('🔍 Diagnosis');
  if (diagnosis.failureType) {
    printField('failure', diagnosis.failureType);
  }
  if (diagnosis.reason !== null) {
    // Revert strings and custom error names are written by the contract author,
    // so they are sanitised before display.
    printField('reason', sanitizeForTerminal(diagnosis.reason));
    // A replay runs on the state after the block: say so, it may not be what the transaction hit.
    if (diagnosis.reasonSource === 'replay') {
      printField('source', 'replay on the state after its block — the transaction itself may have failed differently');
    }
  }
  if (diagnosis.decodedError) {
    const { errorName, args } = diagnosis.decodedError;
    const formattedArgs = args ? args.map(String).join(', ') : '';
    printField('error', sanitizeForTerminal(`${errorName}(${formattedArgs})`));
  }
}

function printGasAnalysis(gas: GasAnalysis): void {
  printSection('⛽ Gas Analysis');
  printField('gas used', `${gas.gasUsed.toString()} / ${gas.gasLimit.toString()} (${gas.gasUsagePercent.toFixed(2)}%)`);

  if (gas.effectiveGasPrice !== null) {
    printField('gas price', `${formatGwei(gas.effectiveGasPrice)} gwei`);
  }

  if (gas.l1Fee !== null) {
    printField('L1 data fee', `${formatEther(gas.l1Fee)} ETH`);
  }

  // Shown only when non-zero: GIWA sets it to 0 today, and a "0 ETH" line on
  // every diagnosis would be noise. It is still counted in the total either way.
  if (gas.operatorFee !== null && gas.operatorFee > 0n) {
    printField('operator fee', `${formatEther(gas.operatorFee)} ETH`);
  }

  // A null component was not read — not zero — and the total counts it as 0,
  // so name what is missing rather than present a lower bound as the cost.
  const missing = [
    gas.effectiveGasPrice === null && 'L2 execution fee',
    gas.l1Fee === null && 'L1 data fee',
    gas.operatorFee === null && 'operator fee',
  ].filter((part): part is string => Boolean(part));
  printField(
    'total cost',
    missing.length > 0
      ? `at least ${gas.totalCostEth} ETH (excludes ${missing.join(', ')} — could not be read)`
      : `${gas.totalCostEth} ETH`,
  );

  if (gas.isOutOfGas) {
    console.log('');
    console.log('  ⚠  OUT OF GAS');
  }
}

/** What to tell the user when a reverted transaction has no trace. */
const TRACE_UNAVAILABLE_HINTS: Record<TraceUnavailableReason, string> = {
  'rate-limited': 'the RPC rate-limited debug_traceTransaction — retry in a moment',
  unsupported: 'this RPC does not serve debug_traceTransaction — use one that does (--rpc)',
  failed: 'debug_traceTransaction failed',
  unverified: 'the trace came back but was left out: checking that the transaction is still in its block failed, or its top-level frame is not this transaction — retry in a moment',
};

function printTrace(trace: TraceCall[] | null, unavailable: TraceUnavailableReason | null): void {
  if (!trace || trace.length === 0) {
    if (unavailable) {
      printSection('🌳 Execution Trace');
      printField('unavailable', TRACE_UNAVAILABLE_HINTS[unavailable]);
    }
    return;
  }

  printSection('🌳 Execution Trace');

  const displayLimit = 50;
  const calls = trace.slice(0, displayLimit);

  for (const call of calls) {
    const indent = '  '.repeat(call.depth + 1);
    const typeLabel = call.type.padEnd(7);
    console.log(`${indent}${typeLabel}${call.to ?? '(contract creation)'}  (gas: ${call.gasUsed.toString()})`);
    if (call.error) {
      console.log(`${indent}  ↩ revert: ${sanitizeForTerminal(call.error)}`);
    }
    if (call.revertReason && call.revertReason !== call.error) {
      console.log(`${indent}  ↩ ${sanitizeForTerminal(call.revertReason)}`);
    }
  }

  if (trace.length > displayLimit) {
    console.log(`  ... and ${trace.length - displayLimit} more calls`);
  }
}

function printSuggestion(suggestion: string): void {
  printSection('💡 Suggestion');
  // The suggestion embeds contract-controlled text: `generateSuggestion` builds
  // "Contract reverted: '<revert string>'" and "Contract reverted with
  // <errorName>(<args>)" from the decoded error. Sanitising `reason` and `error`
  // above but not this would leave the last section of `tx diagnose` as an
  // unfiltered path for the same injection.
  console.log(`  ${sanitizeForTerminal(suggestion)}`);
}

// ── Public entry point ───────────────────────────────────────────────────────

/**
 * Print a human-readable diagnosis of a transaction.
 *
 * For **success** transactions: TX Summary + Gas Analysis + success message.
 * For **reverted** transactions: TX Summary + Diagnosis + Gas Analysis + Trace + Suggestion.
 */
export function printDiagnosisResult(result: DiagnosedTransaction): void {
  const { diagnosis } = result;

  // Always show TX summary
  printTxSummary(result);

  if (diagnosis.failureType === null) {
    // Success: concise output
    printGasAnalysis(diagnosis.gasAnalysis);
    console.log('');
    console.log('  ✅ Transaction succeeded.');
  } else {
    // Failure: full diagnosis
    printDiagnosis(diagnosis);
    printGasAnalysis(diagnosis.gasAnalysis);
    printTrace(diagnosis.trace, diagnosis.traceUnavailableReason);
    printSuggestion(diagnosis.suggestion);
  }
}
