import { describe, it, expect } from 'vitest';

import { parseTokenDecimals, MAX_TOKEN_DECIMALS } from '../../src/resources/token-decimals';

describe('parseTokenDecimals', () => {
  it('accepts a well-formed decimal string', () => {
    expect(parseTokenDecimals('0', 18)).toBe(0);
    expect(parseTokenDecimals('6', 18)).toBe(6);
    expect(parseTokenDecimals('18', 0)).toBe(18);
  });

  it('accepts the upper bound', () => {
    // 77 is the largest value for which 10^decimals still fits in uint256.
    expect(parseTokenDecimals(String(MAX_TOKEN_DECIMALS), 0)).toBe(77);
  });

  it('rejects a partial parse rather than taking the prefix', () => {
    // The reason parseInt is unusable here: it reads a prefix and drops the rest,
    // so malformed explorer data would arrive as a plausible number.
    expect(parseTokenDecimals('18abc', 18)).toBe(18); // fallback, not 18-from-prefix
    expect(parseTokenDecimals('6abc', 18)).toBe(18); // proves it is the fallback
    expect(parseTokenDecimals('1e5', 0)).toBe(0);
    expect(parseTokenDecimals('18.9', 0)).toBe(0);
    expect(parseTokenDecimals('+18', 0)).toBe(0);
    expect(parseTokenDecimals(' 8 ', 0)).toBe(0);
    expect(parseTokenDecimals('0x12', 0)).toBe(0);
  });

  it('rejects out-of-range values', () => {
    expect(parseTokenDecimals('78', 0)).toBe(0);
    expect(parseTokenDecimals('100000', 0)).toBe(0);
  });

  it('rejects leading zeros, which are not canonical', () => {
    expect(parseTokenDecimals('018', 0)).toBe(0);
  });

  it('accepts an in-range number as well as a string', () => {
    // Some explorers send a JSON number rather than a string.
    expect(parseTokenDecimals(6, 18)).toBe(6);
    expect(parseTokenDecimals(0, 18)).toBe(0);
  });

  it('rejects non-integer and out-of-range numbers', () => {
    expect(parseTokenDecimals(6.5, 18)).toBe(18);
    expect(parseTokenDecimals(-1, 18)).toBe(18);
    expect(parseTokenDecimals(100000, 18)).toBe(18);
    expect(parseTokenDecimals(Number.NaN, 18)).toBe(18);
    expect(parseTokenDecimals(Number.POSITIVE_INFINITY, 18)).toBe(18);
  });

  it('falls back for missing or wrongly-typed values', () => {
    expect(parseTokenDecimals(undefined, 18)).toBe(18);
    expect(parseTokenDecimals(null, 18)).toBe(18);
    expect(parseTokenDecimals('', 18)).toBe(18);
    expect(parseTokenDecimals({}, 18)).toBe(18);
    expect(parseTokenDecimals([], 18)).toBe(18);
  });
});
