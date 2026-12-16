import { describe, it, expect } from 'vitest';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { parseExactAmount } from '../../src/actions/transfer/amount';

describe('parseExactAmount', () => {
  it.each([
    ['1.5', 6, 1_500_000n],
    ['1', 0, 1n],
    ['1.50', 1, 15n],          // trailing zeros beyond the precision are exact
    ['2.000', 0, 2n],
    [' 0.25 ', 2, 25n],
    ['0.000000000000000001', 18, 1n],
  ])('parses %s with %i decimals exactly', (amount, decimals, expected) => {
    expect(parseExactAmount(amount, decimals, 'ETH')).toBe(expected);
  });

  it.each([
    ['1.5', 0],                      // parseUnits would send 2
    ['0.0000000000000000001', 18],   // parseUnits would send 0
    ['1.234', 2],
  ])('rejects %s with %i decimals instead of rounding it', (amount, decimals) => {
    const error = (() => { try { parseExactAmount(amount, decimals, 'this token'); } catch (e) { return e; } })();
    expect(error).toBeInstanceOf(GIWAError);
    expect((error as GIWAError).code).toBe(GIWAErrorCode.TRANSFER_INVALID_AMOUNT);
    expect((error as GIWAError).message).toContain('would be rounded');
  });

  it('rejects a non-numeric amount', () => {
    expect(() => parseExactAmount('abc', 18, 'ETH')).toThrow(/Invalid amount "abc"/);
  });

  it('counts trailing zeros off in linear time, even for a long run of them', () => {
    // A trailing-zero regex would rescan the run from every position (polynomial time).
    const zeros = '0'.repeat(200_000);
    const started = Date.now();
    expect(() => parseExactAmount(`1.${zeros}x`, 18, 'ETH')).toThrow(GIWAError);
    expect(parseExactAmount(`1.5${zeros}`, 1, 'ETH')).toBe(15n);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
