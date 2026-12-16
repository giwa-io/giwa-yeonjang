import type { Hex } from 'viem';
import { keccak256, toBytes } from 'viem';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';

const MAX_TICKER_LEN = 31;

/**
 * Encode a ticker string to a uint256 coinType.
 * Format: MSB = length, lower bytes = ASCII chars in little-endian order.
 * Matches Solidity CustomCoinTypes.toCoinType exactly.
 */
export function toCoinType(ticker: string): bigint {
  const bytes = new TextEncoder().encode(ticker);
  if (bytes.length === 0 || bytes.length > MAX_TICKER_LEN) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_INVALID_COIN_TYPE,
      message: `Invalid ticker length: ${bytes.length} (must be 1-${MAX_TICKER_LEN})`,
    });
  }
  let payload = 0n;
  for (let i = 0; i < bytes.length; i++) {
    const ch = bytes[i];
    if (ch < 0x21 || ch > 0x7e) {
      throw new GIWAError({
        code: GIWAErrorCode.DOJANG_INVALID_COIN_TYPE,
        message: `Invalid ticker character: 0x${ch.toString(16)}`,
      });
    }
    payload |= BigInt(ch) << BigInt(8 * i);
  }
  return (BigInt(bytes.length) << 248n) | payload;
}

/**
 * Decode a uint256 coinType back to a ticker string.
 * Matches Solidity CustomCoinTypes.toTicker exactly.
 */
export function toTicker(coinType: bigint): string {
  const len = Number((coinType >> 248n) & 0xffn);
  if (len === 0 || len > MAX_TICKER_LEN) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_INVALID_COIN_TYPE,
      message: `Invalid coinType: length byte is ${len}`,
    });
  }
  const PAYLOAD_MASK = (1n << 248n) - 1n;
  const payload = coinType & PAYLOAD_MASK;
  if (payload >> BigInt(len * 8) !== 0n) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_INVALID_COIN_TYPE,
      message: 'Invalid coinType: excess bytes',
    });
  }
  const chars: number[] = [];
  for (let i = 0; i < len; i++) {
    const ch = Number((payload >> BigInt(8 * i)) & 0xffn);
    if (ch < 0x21 || ch > 0x7e) {
      throw new GIWAError({
        code: GIWAErrorCode.DOJANG_INVALID_COIN_TYPE,
        message: `Invalid coinType: character 0x${ch.toString(16)} at position ${i}`,
      });
    }
    chars.push(ch);
  }
  return String.fromCharCode(...chars);
}

/**
 * Resolve a coinType parameter: if string, encode via toCoinType; if bigint, pass through.
 * Used internally by read/write actions to accept both forms.
 */
export function resolveCoinType(coinType: bigint | string): bigint {
  return typeof coinType === 'string' ? toCoinType(coinType) : coinType;
}

/**
 * Compute codeHash from a code string. keccak256(bytes(code)).
 * Used for isVerifiedCode queries.
 */
export function computeCodeHash(code: string): Hex {
  return keccak256(toBytes(code));
}

/**
 * Canonicalize a domain string per VerifyCodeSpec:
 * - trim leading/trailing spaces (0x20 only, not all whitespace)
 * - remove all internal spaces (0x20)
 * - lowercase ASCII characters only (non-ASCII preserved)
 */
export function canonicalizeDomain(domain: string): string {
  let s = 0, e = domain.length;
  while (s < e && domain.charCodeAt(s) === 0x20) s++;
  while (e > s && domain.charCodeAt(e - 1) === 0x20) e--;
  const trimmed = domain.slice(s, e);
  let result = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed.charCodeAt(i);
    if (ch === 0x20) continue;
    if (ch >= 0x41 && ch <= 0x5a) {
      result += String.fromCharCode(ch + 32);
    } else {
      result += trimmed[i];
    }
  }
  return result;
}
