import { describe, it, expect } from 'vitest';
import { keccak256, toBytes } from 'viem';

import { GIWAError } from '@giwa-io/core';
import {
  toCoinType,
  toTicker,
  resolveCoinType,
  computeCodeHash,
  canonicalizeDomain,
} from '../../../src/actions/dojang/coin-type';

describe('toCoinType / toTicker', () => {
  it('toCoinType("ETH") produces the correct bigint (length=3 in MSB, ASCII little-endian)', () => {
    const result = toCoinType('ETH');
    // E=0x45, T=0x54, H=0x48
    // payload = 0x45 | (0x54 << 8) | (0x48 << 16) = 0x485445
    // coinType = (3n << 248n) | 0x485445n
    const expected = (3n << 248n) | 0x485445n;
    expect(result).toBe(expected);
  });

  it('toTicker(toCoinType("ETH")) round-trips to "ETH"', () => {
    const coinType = toCoinType('ETH');
    expect(toTicker(coinType)).toBe('ETH');
  });

  it('toCoinType("USDT") round-trips via toTicker', () => {
    const coinType = toCoinType('USDT');
    expect(toTicker(coinType)).toBe('USDT');
  });

  it('single-char ticker toCoinType("A") round-trips', () => {
    const coinType = toCoinType('A');
    expect(toTicker(coinType)).toBe('A');
  });

  it('max length (31 chars) works', () => {
    const maxTicker = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ12345'; // 31 chars
    const coinType = toCoinType(maxTicker);
    expect(toTicker(coinType)).toBe(maxTicker);
  });

  it('empty string throws DOJANG_INVALID_COIN_TYPE', () => {
    expect(() => toCoinType('')).toThrow(GIWAError);
    try {
      toCoinType('');
    } catch (e) {
      expect((e as GIWAError).code).toBe('DOJANG_INVALID_COIN_TYPE');
    }
  });

  it('32+ char string throws DOJANG_INVALID_COIN_TYPE', () => {
    const longTicker = 'A'.repeat(32);
    expect(() => toCoinType(longTicker)).toThrow(GIWAError);
    try {
      toCoinType(longTicker);
    } catch (e) {
      expect((e as GIWAError).code).toBe('DOJANG_INVALID_COIN_TYPE');
    }
  });

  it('space character (0x20) throws DOJANG_INVALID_COIN_TYPE', () => {
    expect(() => toCoinType('A B')).toThrow(GIWAError);
    try {
      toCoinType('A B');
    } catch (e) {
      expect((e as GIWAError).code).toBe('DOJANG_INVALID_COIN_TYPE');
    }
  });

  it('control character (0x00) throws DOJANG_INVALID_COIN_TYPE', () => {
    expect(() => toCoinType('A\x00B')).toThrow(GIWAError);
    try {
      toCoinType('A\x00B');
    } catch (e) {
      expect((e as GIWAError).code).toBe('DOJANG_INVALID_COIN_TYPE');
    }
  });

  it('toTicker(0n) throws (length byte 0)', () => {
    expect(() => toTicker(0n)).toThrow(GIWAError);
    try {
      toTicker(0n);
    } catch (e) {
      expect((e as GIWAError).code).toBe('DOJANG_INVALID_COIN_TYPE');
    }
  });
});

describe('resolveCoinType', () => {
  it('resolveCoinType("ETH") returns same as toCoinType("ETH")', () => {
    expect(resolveCoinType('ETH')).toBe(toCoinType('ETH'));
  });

  it('resolveCoinType(42n) returns 42n passthrough', () => {
    expect(resolveCoinType(42n)).toBe(42n);
  });
});

describe('computeCodeHash', () => {
  it('computeCodeHash("hello") returns keccak256(toBytes("hello"))', () => {
    const expected = keccak256(toBytes('hello'));
    expect(computeCodeHash('hello')).toBe(expected);
  });
});

describe('canonicalizeDomain', () => {
  it('trims, removes spaces, lowercases ASCII: "  Hello World  " -> "helloworld"', () => {
    expect(canonicalizeDomain('  Hello World  ')).toBe('helloworld');
  });

  it('no change for already canonical: "foo.com" -> "foo.com"', () => {
    expect(canonicalizeDomain('foo.com')).toBe('foo.com');
  });

  it('lowercases: "FOO.COM" -> "foo.com"', () => {
    expect(canonicalizeDomain('FOO.COM')).toBe('foo.com');
  });
});
