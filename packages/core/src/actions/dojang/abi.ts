import type { Abi } from 'viem';
import { dojangScrollAbi as publishedDojangScrollAbi } from '@giwa-io/dojang-contracts';

// ABI re-exports from @giwa-io/dojang-contracts (versioned dependency)
// easAbi is local — EAS is upstream, not part of dojang-contracts package

export {
  attestationIndexerAbi,
  schemaBookAbi,
  dojangAttesterBookAbi,
} from '@giwa-io/dojang-contracts';

/**
 * The errors DojangScroll 0.5.1 on GIWA Sepolia raises that the published ABI
 * does not declare, as in its verified source
 * (0x33aEe288907a684DbFc9Dd4Fb1603Fe3E7BdAbBd). `@giwa-io/dojang-contracts@0.5.0`
 * — the only version on npm — predates them, so without these entries each
 * revert shows up as an undecoded selector:
 *
 * - `MismatchRootAttester` — the balance root was attested by a different
 *   attester than the one asked for.
 * - `ZeroUid` — an attestation the lookup needs does not exist (what an unissued
 *   address, balance or root returns), `ExpiredAttestation`, `RevokedAttestation`,
 *   `MisMatchRecipient`, `MisMatchSchema` — the attestation verifier's checks.
 *
 * Remove an addition once a newer package ships it; a test fails when that
 * happens so the duplicate does not linger.
 */
export const DOJANG_SCROLL_EXTRA_ERRORS = [
  {
    type: 'error',
    name: 'MismatchRootAttester',
    inputs: [
      { name: 'actual', type: 'address', internalType: 'address' },
      { name: 'expected', type: 'address', internalType: 'address' },
    ],
  },
  { type: 'error', name: 'ZeroUid', inputs: [] },
  {
    type: 'error',
    name: 'ExpiredAttestation',
    inputs: [
      { name: 'attestationUid', type: 'bytes32', internalType: 'bytes32' },
      { name: 'expirationTime', type: 'uint256', internalType: 'uint256' },
    ],
  },
  {
    type: 'error',
    name: 'RevokedAttestation',
    inputs: [
      { name: 'attestationUid', type: 'bytes32', internalType: 'bytes32' },
      { name: 'revocationTime', type: 'uint256', internalType: 'uint256' },
    ],
  },
  {
    type: 'error',
    name: 'MisMatchRecipient',
    inputs: [
      { name: 'actual', type: 'address', internalType: 'address' },
      { name: 'expect', type: 'address', internalType: 'address' },
    ],
  },
  {
    type: 'error',
    name: 'MisMatchSchema',
    inputs: [
      { name: 'actual', type: 'bytes32', internalType: 'bytes32' },
      { name: 'expect', type: 'bytes32', internalType: 'bytes32' },
    ],
  },
] as const;

/** DojangScroll ABI, plus {@link DOJANG_SCROLL_EXTRA_ERRORS}. */
export const dojangScrollAbi = [...publishedDojangScrollAbi, ...DOJANG_SCROLL_EXTRA_ERRORS] as const;

/**
 * ABI subset of EAS (Ethereum Attestation Service) predeploy.
 * Not part of @giwa-io/dojang-contracts — EAS is upstream infrastructure.
 */
export const easAbi = [
  // attest((bytes32,(address,uint64,bool,bytes32,bytes,uint256))) -> bytes32
  {
    name: 'attest',
    type: 'function',
    stateMutability: 'payable',
    inputs: [
      {
        name: 'request',
        type: 'tuple',
        components: [
          { name: 'schema', type: 'bytes32' },
          {
            name: 'data',
            type: 'tuple',
            components: [
              { name: 'recipient', type: 'address' },
              { name: 'expirationTime', type: 'uint64' },
              { name: 'revocable', type: 'bool' },
              { name: 'refUID', type: 'bytes32' },
              { name: 'data', type: 'bytes' },
              { name: 'value', type: 'uint256' },
            ],
          },
        ],
      },
    ],
    outputs: [{ name: '', type: 'bytes32' }],
  },
  // getAttestation(bytes32) -> Attestation tuple
  {
    name: 'getAttestation',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'uid', type: 'bytes32' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'uid', type: 'bytes32' },
          { name: 'schema', type: 'bytes32' },
          { name: 'time', type: 'uint64' },
          { name: 'expirationTime', type: 'uint64' },
          { name: 'revocationTime', type: 'uint64' },
          { name: 'refUID', type: 'bytes32' },
          { name: 'recipient', type: 'address' },
          { name: 'attester', type: 'address' },
          { name: 'revocable', type: 'bool' },
          { name: 'data', type: 'bytes' },
        ],
      },
    ],
  },
  // revoke((bytes32 schema, (bytes32 uid, uint256 value))) -> void
  {
    name: 'revoke',
    type: 'function',
    stateMutability: 'payable',
    inputs: [
      {
        name: 'request',
        type: 'tuple',
        components: [
          { name: 'schema', type: 'bytes32' },
          {
            name: 'data',
            type: 'tuple',
            components: [
              { name: 'uid', type: 'bytes32' },
              { name: 'value', type: 'uint256' },
            ],
          },
        ],
      },
    ],
    outputs: [],
  },
] as const satisfies Abi;
