import type { Address, Hash, Hex, TransactionReceipt } from 'viem';

// ── Read Params ──

export interface IsVerifiedAddressParams {
  address: Address;
  attesterId: Hex; // DojangAttesterId (bytes32)
  dojangScrollAddress?: Address;
}

export interface GetVerifiedAddressUidParams {
  address: Address;
  attesterId: Hex;
  dojangScrollAddress?: Address;
}

export interface GetVerifiedBalanceParams {
  address: Address;
  coinType: bigint | string; // bigint (raw) or string (ticker, auto-encoded via toCoinType)
  snapshotAt: bigint; // uint64 unix timestamp
  attesterId: Hex;
  dojangScrollAddress?: Address;
}

export interface IsVerifiedCodeParams {
  codeHash: Hex; // bytes32, or pass raw code string and use computeCodeHash
  domain: string; // will be canonicalized internally
  attesterId: Hex;
  dojangScrollAddress?: Address;
}

export interface ListAttestationsParams {
  schemaUid: Hex; // EAS schema UID (bytes32)
  attester: Address;
  key?: Hex; // exact bytes32 bucket; defaults to zero (keyless), never a wildcard
  attestationIndexerAddress?: Address;
}

// ── Write Params ──

export interface AttestVerifiedAddressParams {
  address: Address; // recipient of attestation
  /**
   * The attester this attestation is issued as. Not part of the EAS call (EAS
   * records the signer), but when given it must be registered to the signing
   * account in the DojangAttesterBook — otherwise a lookup with this id would not
   * find the attestation. Checked before sending.
   */
  attesterId?: Hex;
  /** DojangAttesterBook address override (defaults to the chain's). */
  dojangAttesterBookAddress?: Address;
  expirationTime?: bigint; // 0n = no expiration
  revocable?: boolean; // default true
  easAddress?: Address;
  schemaBookAddress?: Address;
}

export interface AttestVerifiedBalanceParams {
  address: Address; // recipient
  coinType: bigint | string;
  snapshotAt: bigint;
  amount: bigint;
  salt: Hex; // bytes32
  proofs: Hex[]; // bytes32[] merkle proofs
  /**
   * The attester whose balance root this balance is issued under. Its current
   * address in the DojangAttesterBook must be the signing account (DojangScroll
   * reads the balance back under that address), and so must the root's
   * attester. Both checked before sending.
   */
  attesterId: Hex;
  /**
   * The DojangAttesterBook to check `attesterId` in. By default the one
   * DojangScroll reads (its `_dojangAttesterBook()`); when given, it must be
   * that Book.
   */
  dojangAttesterBookAddress?: Address;
  expirationTime?: bigint;
  revocable?: boolean;
  easAddress?: Address;
  schemaBookAddress?: Address;
  dojangScrollAddress?: Address; // override for BalanceRoot lookup
}

export interface AttestVerifiedCodeParams {
  codeHash: Hex; // bytes32
  domain: string;
  address?: Address; // recipient of attestation (defaults to client.address)
  /**
   * The attester this attestation is issued as. Not part of the EAS call (EAS
   * records the signer), but when given it must be registered to the signing
   * account in the DojangAttesterBook — otherwise a lookup with this id would not
   * find the attestation. Checked before sending.
   */
  attesterId?: Hex;
  /** DojangAttesterBook address override (defaults to the chain's). */
  dojangAttesterBookAddress?: Address;
  expirationTime?: bigint;
  revocable?: boolean;
  easAddress?: Address;
  schemaBookAddress?: Address;
}

export interface RevokeVerifiedAddressParams {
  uid: Hex; // bytes32 EAS attestation UID to revoke
  easAddress?: Address;
  schemaBookAddress?: Address; // overrides ADDRESS_DOJANG schema resolution
}

// ── Read Params (attestation detail) ──

export interface GetAttestationParams {
  uid: Hex; // bytes32 EAS attestation UID
  easAddress?: Address;
}

/**
 * Full on-chain EAS attestation record, as returned by EAS.getAttestation(uid).
 * `revocationTime > 0n` means the attestation has been revoked.
 * `expirationTime > 0n && < now` means it has expired.
 */
export interface Attestation {
  uid: Hex;
  schema: Hex;
  time: bigint; // issuance unix time (uint64)
  expirationTime: bigint; // 0n = no expiration
  revocationTime: bigint; // 0n = not revoked
  refUID: Hex;
  recipient: Address;
  attester: Address;
  revocable: boolean;
  data: Hex;
}

// ── Results ──

export interface AttestResult {
  hash: Hash;
  receipt: TransactionReceipt;
  /**
   * Set for a smart-account call: the UserOperation that was submitted. `hash` is
   * the bundle transaction that carried it, which can hold other operations too —
   * this is the key to this one (`eth_getUserOperationReceipt`, or its
   * `UserOperationEvent` in the bundle's logs).
   */
  userOpHash?: Hash;
}

/** Dojang types, one per EAS schema resolver. */
export type DojangType = 'address' | 'balance' | 'balance-root' | 'verify-code';

/** A Dojang attester as returned by `listDojangAttesters`. */
export interface DojangAttesterInfo {
  /** bytes32 attester ID used by DojangScroll queries. */
  attesterId: Hex;
  /** Published name (`upbit`, `testnet-faucet`); null when the ID's preimage is not public. */
  name: string | null;
  /** Address currently registered in the DojangAttesterBook; null if unregistered. */
  address: Address | null;
  /** Dojang types whose resolver allowlists this attester's current address. */
  dojangTypes: DojangType[];
  /** Block of the latest `AttesterRegistered` event for this ID. */
  registeredAtBlock: bigint;
  /** Timestamp of that event as reported by the explorer; null if absent. */
  registeredAt: string | null;
}
