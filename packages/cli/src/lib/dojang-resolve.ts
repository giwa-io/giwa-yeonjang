import { DOJANG_ATTESTER_NAMES } from '@giwa-io/core';

/**
 * Attester resolution for the `giwa dojang` commands.
 *
 * The Dojang read/write actions take a bytes32 `attesterId` (a `DojangAttesterId`).
 * Users may pass either a friendly name or a raw bytes32 hex value via `--attester`:
 *
 *   - **Name resolution:** A small map turns attester *names* whose bytes32 id is
 *     published (docs.giwa.io, Dojang contracts) into that id: `upbit` →
 *     `DOJANG_ATTESTER_IDS.UPBIT_KOREA`, `testnet-faucet` →
 *     `DOJANG_ATTESTER_IDS.TESTNET_FAUCET`. A wallet that got its Dojang from the
 *     GIWA Playground is verified under `testnet-faucet`, not `upbit`.
 *
 *   - **Raw hex passthrough:** Any 32-byte hex string (`0x` + 64 hex chars)
 *     is accepted directly and returned unchanged. This is how attesters whose id
 *     has no published name are used — `giwa dojang attesters` lists them.
 *
 * Mirrors the `resolvePolicyId` "hex passthrough with validation, else map" pattern
 * in `commands/fund.ts`.
 */

/**
 * Known attester *names* to their bytes32 ids — the SDK's `DOJANG_ATTESTER_NAMES`,
 * the same names `giwa dojang attesters` shows. Attesters without a published name
 * are still usable by passing their raw bytes32 hex.
 */
const ATTESTER_NAME_TO_ID: Record<string, `0x${string}`> = DOJANG_ATTESTER_NAMES;

/** The `--attester` option's description, with the names taken from the SDK. */
export const ATTESTER_OPTION_DESCRIPTION =
  `Attester name (${Object.keys(DOJANG_ATTESTER_NAMES).join(', ')}) or raw bytes32 hex`;

/**
 * Resolve an attester identifier to a bytes32 hex `attesterId`.
 *
 * - A 32-byte hex string (`0x` + 64 hex chars) is validated and returned unchanged
 *   (raw passthrough). This is how attesters without a published name are
 *   supplied — list them with `giwa dojang attesters`.
 * - A friendly name is resolved case-insensitively (trimmed): `upbit`, `testnet-faucet`.
 * - Anything else throws (invalid hex length, or unknown name).
 *
 * @param input - Attester name (e.g. `upbit`) or raw bytes32 hex.
 * @returns The bytes32 `attesterId`.
 * @throws Error if `input` is a 0x-prefixed value that is not exactly 32 bytes.
 * @throws Error `Unknown attester "<input>". Known names: upbit, testnet-faucet. …`
 *
 * @example
 * ```ts
 * resolveAttesterId('upbit');                 // → DOJANG_ATTESTER_IDS.UPBIT_KOREA
 * resolveAttesterId('0x' + 'ab'.repeat(32));  // → that hex, unchanged
 * ```
 */
export function resolveAttesterId(input: string): `0x${string}` {
  const trimmed = input.trim();

  if (trimmed.startsWith('0x')) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(trimmed)) {
      throw new Error(
        `Invalid attester ID: must be a 32-byte hex string (0x + 64 hex chars), got "${input}".`,
      );
    }
    return trimmed as `0x${string}`;
  }

  const normalized = trimmed.toLowerCase();
  if (Object.hasOwn(ATTESTER_NAME_TO_ID, normalized)) {
    return ATTESTER_NAME_TO_ID[normalized];
  }

  // Only names with a published bytes32 id are resolvable. Point at the command
  // that lists the rest so users do not assume an attester is simply missing.
  throw new Error(
    `Unknown attester "${input}". Known names: ${Object.keys(ATTESTER_NAME_TO_ID).join(', ')}. ` +
      'Other attesters must be passed as a raw bytes32 hex id (0x + 64 hex chars) — ' +
      'run `giwa dojang attesters` to list them.',
  );
}

/**
 * Resolve a `--coin` value to the SDK's `coinType` parameter.
 *
 * - An all-digit string is a raw uint256 `coinType` → returned as a `bigint`.
 * - Anything else is treated as a ticker string (e.g. `ETH`) and returned
 *   unchanged; the SDK encodes it via `toCoinType`.
 *
 * Shared by `dojang balance` (read) and `dojang attest balance` (write) so both
 * paths interpret `--coin` identically.
 *
 * @example
 * ```ts
 * resolveCoinType('ETH');   // → 'ETH'  (ticker passthrough)
 * resolveCoinType('12345'); // → 12345n (raw uint256)
 * ```
 */
export function resolveCoinType(input: string): bigint | string {
  return /^\d+$/.test(input) ? BigInt(input) : input;
}

/** bytes32 hex shape: `0x` + exactly 64 hex chars. */
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;

/**
 * Validate a bytes32 hex value and return it typed, or throw a clear error.
 *
 * Used for `--salt`, merkle proof entries, and any other bytes32 CLI input so a
 * malformed value is rejected up front (before a tx is built) with a message that
 * names the offending flag — rather than surfacing as an opaque SDK/RPC error.
 *
 * @param value - The candidate hex string.
 * @param label - Human-facing name of the input (e.g. `--salt`, `proof entry`).
 * @throws Error `Invalid {label}: "{value}" (expected bytes32 hex: 0x + 64 hex chars)`
 */
export function parseBytes32(value: string, label: string): `0x${string}` {
  const v = value.trim();
  if (!BYTES32_RE.test(v)) {
    throw new Error(`Invalid ${label}: "${value}" (expected bytes32 hex: 0x + 64 hex chars)`);
  }
  return v as `0x${string}`;
}

/**
 * Parse a non-negative integer CLI argument into a `bigint`, or throw a clear error.
 *
 * `BigInt('abc')` throws an opaque `SyntaxError: Cannot convert abc to a BigInt`.
 * This wraps the parse so a bad `--snapshot` / `--amount` / `--expiration` value
 * fails with a message that names the flag, before any transaction is built.
 *
 * @param value - The candidate numeric string (digits only, optional surrounding space).
 * @param label - Human-facing name of the input (e.g. `--snapshot`).
 * @throws Error `Invalid {label}: "{value}" (expected a non-negative integer)`
 */
export function parseUint(value: string, label: string): bigint {
  const v = value.trim();
  if (!/^\d+$/.test(v)) {
    throw new Error(`Invalid ${label}: "${value}" (expected a non-negative integer)`);
  }
  return BigInt(v);
}
