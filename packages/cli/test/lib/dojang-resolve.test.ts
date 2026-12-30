import { describe, it, expect } from 'vitest';
import { keccak256, toHex } from 'viem';
import { DOJANG_ATTESTER_NAMES, dojangAttesterName } from '@giwa-io/core';

import {
  ATTESTER_OPTION_DESCRIPTION,
  resolveAttesterId,
  resolveCoinType,
  parseBytes32,
  parseUint,
} from '../../src/lib/dojang-resolve';

// The real @giwa-io/core export is used here (NOT mocked) so we assert against the
// actual UPBIT_KOREA id derived the same way the SDK derives it.
const UPBIT_KOREA_ID = keccak256(toHex('dojang.dojangattesterids.upbitkorea'));
const TESTNET_FAUCET_ID = keccak256(toHex('dojang.dojangattesterids.testnetfaucet'));

describe('attester names (one list, from the SDK)', () => {
  it('resolves every name the listing shows back to its id', () => {
    for (const [name, id] of Object.entries(DOJANG_ATTESTER_NAMES)) {
      expect(resolveAttesterId(name)).toBe(id);
      expect(dojangAttesterName(id)).toBe(name);
    }
  });

  it('names every published attester in the --attester help', () => {
    for (const name of Object.keys(DOJANG_ATTESTER_NAMES)) expect(ATTESTER_OPTION_DESCRIPTION).toContain(name);
  });
});

describe('resolveAttesterId', () => {
  it("resolves 'upbit' to the UPBIT_KOREA bytes32 id", () => {
    expect(resolveAttesterId('upbit')).toBe(UPBIT_KOREA_ID);
  });

  it('is case-insensitive and trims whitespace', () => {
    expect(resolveAttesterId('UPBIT')).toBe(UPBIT_KOREA_ID);
    expect(resolveAttesterId(' upbit ')).toBe(UPBIT_KOREA_ID);
    expect(resolveAttesterId(' Upbit ')).toBe(UPBIT_KOREA_ID);
  });

  it('passes a valid 32-byte hex string through unchanged', () => {
    const raw = ('0x' + 'ab'.repeat(32)) as `0x${string}`;
    expect(resolveAttesterId(raw)).toBe(raw);
  });

  it('trims surrounding whitespace around a raw hex value', () => {
    const raw = '0x' + 'cd'.repeat(32);
    expect(resolveAttesterId(`  ${raw}  `)).toBe(raw);
  });

  it('throws for a hex string that is not exactly 32 bytes', () => {
    expect(() => resolveAttesterId('0xdeadbeef')).toThrow(/32-byte hex/);
  });

  it('throws the unknown-name error listing the resolvable names', () => {
    expect(() => resolveAttesterId('nope')).toThrow(
      'Unknown attester "nope". Known names: upbit, testnet-faucet.',
    );
  });

  it("resolves 'testnet-faucet' to the published TESTNET_FAUCET id", () => {
    // Playground-issued Dojangs are verified under this attester, not upbit.
    expect(resolveAttesterId('testnet-faucet')).toBe(TESTNET_FAUCET_ID);
    expect(resolveAttesterId('  Testnet-Faucet ')).toBe(TESTNET_FAUCET_ID);
  });

  it('reports an unpublished name even when it matches an inherited property', () => {
    expect(() => resolveAttesterId('constructor')).toThrow(
      /Unknown attester "constructor"\. Known names: .*giwa dojang attesters/,
    );
  });

  it('points to `giwa dojang attesters` for unknown names', () => {
    expect(() => resolveAttesterId('acme')).toThrow(
      /Unknown attester "acme"\. Known names: upbit, testnet-faucet\. .*giwa dojang attesters/,
    );
  });
});

describe('resolveCoinType', () => {
  it('passes a ticker string through unchanged', () => {
    expect(resolveCoinType('ETH')).toBe('ETH');
  });

  it('treats an all-digit value as a raw uint256 bigint', () => {
    expect(resolveCoinType('12345')).toBe(12345n);
  });
});

describe('parseBytes32', () => {
  it('returns a valid bytes32 hex value unchanged (trimmed)', () => {
    const v = '0x' + 'ab'.repeat(32);
    expect(parseBytes32(`  ${v}  `, '--salt')).toBe(v);
  });

  it('throws a labelled error for a malformed bytes32 value', () => {
    expect(() => parseBytes32('0xdeadbeef', '--salt')).toThrow(
      'Invalid --salt: "0xdeadbeef" (expected bytes32 hex: 0x + 64 hex chars)',
    );
  });
});

describe('parseUint', () => {
  it('parses a non-negative integer string into a bigint', () => {
    expect(parseUint('1700000000', '--snapshot')).toBe(1700000000n);
    expect(parseUint('0', '--amount')).toBe(0n);
  });

  it('throws a labelled error for a non-numeric value', () => {
    expect(() => parseUint('abc', '--snapshot')).toThrow(
      'Invalid --snapshot: "abc" (expected a non-negative integer)',
    );
  });

  it('rejects negative and decimal values', () => {
    expect(() => parseUint('-1', '--amount')).toThrow(/expected a non-negative integer/);
    expect(() => parseUint('1.5', '--amount')).toThrow(/expected a non-negative integer/);
  });
});
