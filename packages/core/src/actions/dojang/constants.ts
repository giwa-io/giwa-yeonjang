import type { Address, Hex } from 'viem';
import { keccak256, toHex } from 'viem';

// ── Predeploys (OP Stack fixed) ──
export const PREDEPLOYS = {
  SCHEMA_REGISTRY: '0x4200000000000000000000000000000000000020' as Address,
  EAS: '0x4200000000000000000000000000000000000021' as Address,
} as const;

// ── Schema IDs (not exported) ──
export const DOJANG_SCHEMA_IDS = {
  ADDRESS_DOJANG: keccak256(toHex('dojang.dojangschemaids.address')),
  BALANCE_DOJANG: keccak256(toHex('dojang.dojangschemaids.balance')),
  BALANCE_ROOT_DOJANG: keccak256(toHex('dojang.dojangschemaids.balanceroot')),
  VERIFY_CODE_DOJANG: keccak256(toHex('dojang.dojangschemaids.verifycode')),
} as const;

// ── Attester IDs (exported) ──
//
// Both IDs are listed on docs.giwa.io (giwa-ecosystem/dojang/contracts). A wallet
// that received its Dojang from the GIWA Playground is verified under
// TESTNET_FAUCET, not UPBIT_KOREA — querying with the wrong ID returns false.
export const DOJANG_ATTESTER_IDS = {
  UPBIT_KOREA: keccak256(toHex('dojang.dojangattesterids.upbitkorea')),
  TESTNET_FAUCET: keccak256(toHex('dojang.dojangattesterids.testnetfaucet')),
} as const;

/**
 * Published attester names → their ids: the names `listDojangAttesters` shows,
 * and the ones the CLI accepts for `--attester`. Add a name only together with a
 * published id in `DOJANG_ATTESTER_IDS`; an attester without one is used by its
 * raw bytes32 id.
 */
export const DOJANG_ATTESTER_NAMES = {
  upbit: DOJANG_ATTESTER_IDS.UPBIT_KOREA,
  'testnet-faucet': DOJANG_ATTESTER_IDS.TESTNET_FAUCET,
} as const;

/** The published name of an attester id, or null. */
export function dojangAttesterName(attesterId: string): string | null {
  const id = attesterId.toLowerCase();
  return Object.entries(DOJANG_ATTESTER_NAMES).find(([, known]) => known.toLowerCase() === id)?.[0] ?? null;
}

// ── Known Attester Addresses (for reference / test fixtures) ──
//
// Snapshot of DojangAttesterBook.getAttester(id) on GIWA Sepolia. The book can
// re-register an ID to a new address (UPBIT_KOREA moved on 2026-03-06), so
// anything that must be current should read the book — see getAttesterAddress.
export const KNOWN_ATTESTERS = {
  UPBIT_KOREA: '0x09B170CA2A006081042992bCE7379B85a02149C6' as Address,
  TESTNET_FAUCET: '0x63CCe2b569A7bC35895ee24306c1512fefc06121' as Address,
} as const;
