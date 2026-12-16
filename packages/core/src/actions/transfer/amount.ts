import { parseUnits } from 'viem';

import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';

/**
 * Parse a human-readable amount into the smallest unit, refusing to round.
 *
 * viem's `parseUnits` rounds digits beyond `decimals`: `"1.5"` for a 0-decimal
 * token becomes `2`, and a 19th ETH decimal is rounded away. For a transfer that
 * means sending something other than what the caller typed — and what a
 * confirmation prompt showed. An amount that cannot be represented exactly is
 * rejected instead. Trailing zeros are fine (`"1.50"` with 1 decimal).
 *
 * @throws {GIWAError} `TRANSFER_INVALID_AMOUNT` when the amount has more decimal
 *   places than `decimals`, or is not a decimal number.
 */
export function parseExactAmount(amount: string, decimals: number, unit: string): bigint {
  // `unit` only names the asset in the error message ("ETH", "this token").
  const fraction = amount.trim().split('.')[1] ?? '';
  // Significant decimals: trailing zeros counted off by hand — a `/0+$/` would
  // rescan the zeros from every position, quadratic on a long run of them.
  let significant = fraction.length;
  while (significant > 0 && fraction[significant - 1] === '0') significant--;
  if (significant > decimals) {
    throw new GIWAError({
      code: GIWAErrorCode.TRANSFER_INVALID_AMOUNT,
      message: `Amount "${amount}" has more decimal places than ${unit} supports (${decimals}); it would be rounded.`,
      details: { received: amount, decimals },
    });
  }
  try {
    return parseUnits(amount.trim(), decimals);
  } catch {
    throw new GIWAError({
      code: GIWAErrorCode.TRANSFER_INVALID_AMOUNT,
      message: `Invalid amount "${amount}". Expected a numeric value (e.g. "1.5").`,
      details: { received: amount },
    });
  }
}
