/**
 * Largest `decimals` for which `10^decimals` still fits in uint256.
 *
 * ERC-20 declares `decimals` as uint8, but explorer APIs return it as a JSON string,
 * so nothing enforces that range by the time it reaches us. 78 digits overflows
 * uint256, making 77 the practical ceiling for any token that can hold a balance.
 */
export const MAX_TOKEN_DECIMALS = 77;

/** Strict decimal integer: no partial parse, no exponent, no sign, no whitespace. */
const DECIMAL_INT_RE = /^(0|[1-9]\d*)$/;

/**
 * Parse a `decimals` value that came from outside the trust boundary.
 *
 * Explorer responses carry `decimals` as a string, which rules out `parseInt`:
 * it parses a prefix and discards the rest, so `"18abc"` yields 18 and `"1e5"`
 * yields 1 — malformed input reaching the display layer as a plausible number.
 * The whole string has to match, and the result has to be in range.
 *
 * @param value - Raw value from the explorer (string or number).
 * @param fallback - Returned when the value is missing, malformed, or out of range.
 *
 * @example
 * ```ts
 * parseTokenDecimals('18', 18);      // 18
 * parseTokenDecimals('18abc', 18);   // 18 — fallback, not a partial parse
 * parseTokenDecimals('100000', 0);   // 0  — out of range
 * ```
 */
export function parseTokenDecimals(value: unknown, fallback: number): number {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= MAX_TOKEN_DECIMALS
      ? value
      : fallback;
  }
  if (typeof value !== 'string' || !DECIMAL_INT_RE.test(value)) return fallback;
  const parsed = Number(value);
  return parsed <= MAX_TOKEN_DECIMALS ? parsed : fallback;
}
