import { describe, it, expect } from 'vitest';

import { generateSuggestion } from '../../../src/actions/diagnostics/suggestion';
import type { GasAnalysis, DecodedError } from '../../../src/actions/diagnostics/types';

/* ------------------------------------------------------------------ */
/*  Helper to create minimal GasAnalysis for suggestion tests          */
/* ------------------------------------------------------------------ */

function makeGasAnalysis(overrides: Partial<GasAnalysis> = {}): GasAnalysis {
  return {
    gasLimit: 100000n,
    gasUsed: 50000n,
    gasUsagePercent: 50,
    isOutOfGas: false,
    effectiveGasPrice: 1000000000n,
    l1Fee: null,
    operatorFee: null,
    totalCostWei: 50_000_000_000_000n,
    totalCostEth: '0.00005',
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/*  generateSuggestion                                                 */
/* ------------------------------------------------------------------ */

describe('generateSuggestion', () => {
  it('returns success message when failureType is null', () => {
    const result = generateSuggestion({
      failureType: null,
      decodedError: null,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toBe('Transaction succeeded.');
  });

  it('generates Error(string) suggestion', () => {
    const decodedError: DecodedError = {
      errorName: 'Error',
      args: ['Insufficient balance'],
    };

    const result = generateSuggestion({
      failureType: 'revert',
      decodedError,
      reason: 'Insufficient balance',
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toBe("Contract reverted: 'Insufficient balance'. Verify caller permissions and input values.");
  });

  it('generates Panic(uint256) suggestion with code message', () => {
    const decodedError: DecodedError = {
      errorName: 'Panic',
      args: [0x11n],
    };

    const result = generateSuggestion({
      failureType: 'revert',
      decodedError,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toBe('Solidity panic: Arithmetic overflow or underflow. Review the contract logic.');
  });

  it('generates Panic suggestion with unknown code', () => {
    const decodedError: DecodedError = {
      errorName: 'Panic',
      args: [0xFFn],
    };

    const result = generateSuggestion({
      failureType: 'revert',
      decodedError,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toContain('Solidity panic');
    expect(result).toContain('255');
  });

  it('generates known custom error suggestion (InsufficientAllowance)', () => {
    const decodedError: DecodedError = {
      errorName: 'InsufficientAllowance',
      args: ['0x1234567890abcdef1234567890abcdef12345678', 100n, 200n],
    };

    const result = generateSuggestion({
      failureType: 'revert',
      decodedError,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toBe('Call approve() on the token contract first to grant sufficient allowance.');
  });

  it('generates known custom error suggestion (OwnableUnauthorizedAccount)', () => {
    const decodedError: DecodedError = {
      errorName: 'OwnableUnauthorizedAccount',
      args: ['0x1234567890abcdef1234567890abcdef12345678'],
    };

    const result = generateSuggestion({
      failureType: 'revert',
      decodedError,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toBe('Only the contract owner can call this function. Use the owner account.');
  });

  it('generates unknown custom error suggestion with args', () => {
    const decodedError: DecodedError = {
      errorName: 'CustomError',
      args: [42n, 'hello'],
    };

    const result = generateSuggestion({
      failureType: 'revert',
      decodedError,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toContain('CustomError');
    expect(result).toContain('42');
    expect(result).toContain('hello');
    expect(result).toContain('Check the contract documentation.');
  });

  it('generates revert suggestion with no decoded error', () => {
    const result = generateSuggestion({
      failureType: 'revert',
      decodedError: null,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toContain('--abi');
    expect(result).toContain('reverted');
  });

  it('generates out-of-gas suggestion with percent and limit', () => {
    const gasAnalysis = makeGasAnalysis({
      gasLimit: 100000n,
      gasUsed: 96000n,
      gasUsagePercent: 96,
      isOutOfGas: true,
    });

    const result = generateSuggestion({
      failureType: 'out-of-gas',
      decodedError: null,
      reason: null,
      gasAnalysis,
    });

    expect(result).toContain('96.00%');
    expect(result).toContain('100000');
    expect(result).toContain('gas limit');
    expect(result).toContain('Increase the gas limit');
  });

  it('generates nonce-error suggestion', () => {
    const result = generateSuggestion({
      failureType: 'nonce-error',
      decodedError: null,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toContain('nonce');
  });

  it('generates insufficient-funds suggestion', () => {
    const result = generateSuggestion({
      failureType: 'insufficient-funds',
      decodedError: null,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toContain('ETH');
    expect(result).toContain('Fund');
  });

  it('generates unknown failure suggestion', () => {
    const result = generateSuggestion({
      failureType: 'unknown',
      decodedError: null,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toBe('Transaction failed. Provide the contract ABI with --abi for detailed diagnosis.');
  });

  it('handles unknown custom error with undefined args', () => {
    const decodedError: DecodedError = {
      errorName: 'SomeError',
      args: undefined,
    };

    const result = generateSuggestion({
      failureType: 'revert',
      decodedError,
      reason: null,
      gasAnalysis: makeGasAnalysis(),
    });

    expect(result).toContain('SomeError');
    expect(result).toContain('Check the contract documentation.');
  });
});

describe('generateSuggestion — Karst per-transaction gas cap', () => {
  it('names the cap when advising a higher gas limit', () => {
    const result = generateSuggestion({
      failureType: 'out-of-gas',
      decodedError: null,
      reason: null,
      gasAnalysis: makeGasAnalysis({ gasLimit: 100000n, gasUsed: 100000n, gasUsagePercent: 100, isOutOfGas: true }),
    });
    expect(result).toContain('Increase the gas limit');
    expect(result).toContain('16777216');
  });

  it('does not advise raising a limit that is already at the cap', () => {
    const result = generateSuggestion({
      failureType: 'out-of-gas',
      decodedError: null,
      reason: null,
      gasAnalysis: makeGasAnalysis({
        gasLimit: 16_777_216n,
        gasUsed: 16_777_216n,
        gasUsagePercent: 100,
        isOutOfGas: true,
      }),
    });
    expect(result).not.toContain('Increase the gas limit');
    expect(result).toContain('cannot be raised further');
    expect(result).toContain('split the work');
  });
});

describe('generateSuggestion — deposit transactions are exempt from the cap', () => {
  it('keeps the plain advice without mentioning the cap', () => {
    const result = generateSuggestion({
      failureType: 'out-of-gas',
      decodedError: null,
      reason: null,
      gasCapApplies: false,
      gasAnalysis: makeGasAnalysis({
        gasLimit: 20_000_000n,
        gasUsed: 20_000_000n,
        gasUsagePercent: 100,
        isOutOfGas: true,
      }),
    });
    expect(result).toContain('Increase the gas limit.');
    expect(result).not.toContain('16777216');
    expect(result).not.toContain('cannot be raised');
  });
});

describe('generateSuggestion — what is known of an undecoded revert', () => {
  const revert = (revertDataState: 'undecoded' | 'empty' | 'unknown' | 'not-a-revert', reason = 'x') =>
    generateSuggestion({ failureType: 'revert', decodedError: null, reason, gasAnalysis: makeGasAnalysis(), revertDataState });

  it('asks for an ABI only for data that did not decode', () => {
    expect(revert('undecoded')).toContain('--abi');
    for (const state of ['empty', 'unknown', 'not-a-revert'] as const) expect(revert(state)).not.toContain('--abi');
  });

  it('says the contract gave no reason for an empty revert', () => {
    expect(revert('empty')).toContain('gave no reason');
  });

  it('says the reason could not be read, and where to read it', () => {
    const unknown = (traceUnavailableReason: 'rate-limited' | 'unsupported' | 'failed' | 'unverified', replayOutcome: 'unread' | 'not-reverted' | 'no-data' | null) =>
      generateSuggestion({ failureType: 'revert', decodedError: null, reason: 'x', gasAnalysis: makeGasAnalysis(), revertDataState: 'unknown', traceUnavailableReason, replayOutcome });
    expect(unknown('unsupported', 'unread')).toMatch(/replay failed — retry later.*does not serve debug_traceTransaction/);
    expect(unknown('rate-limited', 'unread')).toContain('The trace was rate limited: retry later');
    // A replay pinned to the block reads the same state again: no "retry" for it.
    expect(unknown('rate-limited', 'not-reverted')).toMatch(/^The revert reason could not be read\. Replayed on the state after its block, the call does not fail/);
    expect(unknown('failed', 'no-data')).toContain('reverted without revert data');
    expect(unknown('unverified', 'unread')).toContain('checking that the transaction is still in its block');
    // A creation is not replayed at all.
    expect(unknown('rate-limited', null)).toContain('A contract creation cannot be replayed');
  });

  it('says a decoded error seen only in a replay may not be what the transaction hit', () => {
    const decodedError = { errorName: 'Error', args: ['Insufficient balance'] };
    const fromReplay = generateSuggestion({ failureType: 'revert', decodedError, reason: 'Insufficient balance', gasAnalysis: makeGasAnalysis(), reasonSource: 'replay', traceUnavailableReason: 'rate-limited' });
    expect(fromReplay).toMatch(/^Seen in a replay on the state after its block.*Contract reverted: 'Insufficient balance'.*The trace was rate limited: retry later/);
    // The trace came back without output: another RPC would not help.
    const withTrace = generateSuggestion({ failureType: 'revert', decodedError, reason: 'Insufficient balance', gasAnalysis: makeGasAnalysis(), reasonSource: 'replay', traceFetched: true });
    expect(withTrace).toContain("The trace came back without the top-level call's output");
    expect(withTrace).not.toContain('serves debug_traceTransaction');
    const fromTrace = generateSuggestion({ failureType: 'revert', decodedError, reason: 'Insufficient balance', gasAnalysis: makeGasAnalysis(), reasonSource: 'trace' });
    expect(fromTrace).toMatch(/^Contract reverted/);
  });

  it('does not send a caller with a trace in hand to an RPC that serves one', () => {
    const withTrace = generateSuggestion({ failureType: 'revert', decodedError: null, reason: 'x', gasAnalysis: makeGasAnalysis(), revertDataState: 'unknown', traceFetched: true });
    expect(withTrace).toContain("The trace came back without the top-level call's output");
    expect(withTrace).not.toContain('debug_traceTransaction');
  });

  it("names the trace's error for a call that stopped another way", () => {
    expect(revert('not-a-revert', 'invalid opcode: INVALID')).toContain('"invalid opcode: INVALID"');
  });
});
