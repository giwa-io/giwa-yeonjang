import type { Address, Abi, Hash, Hex } from 'viem';

export type TransactionStatus = 'success' | 'reverted' | 'pending';

/**
 * How far a transaction has progressed toward a sealed L2 block.
 *
 * GIWA runs Flashblocks: RPC nodes return a receipt as soon as the sequencer
 * preconfirms the transaction (within ~200ms), before the block that will contain
 * it is sealed. A preconfirmed receipt already carries a status and gas used, but
 * its block does not exist yet — the block hash changes on every query and cannot
 * be fetched.
 *
 * - `pending`: not included in any block or preconfirmation yet
 * - `preconfirmed`: the result is a preconfirmation, not a sealed block's
 *   receipt — `blockHash` is `null` and the result can still change, even if a
 *   block at that height has sealed since
 * - `sealed`: the result comes from a sealed L2 block (the `unsafe` stage or
 *   later — this does not mean `safe` or `finalized`)
 */
export type TransactionInclusion = 'pending' | 'preconfirmed' | 'sealed';

export interface GetTransactionParams {
  hash: Hash;
  abi?: Abi;
  /**
   * When true, automatically resolves ABI via Blockscout / 4byte.directory
   * for calldata and log decoding. Ignored when `abi` is explicitly provided.
   * @default false
   */
  autoResolve?: boolean;
}

export interface DecodedCallInput {
  name: string;
  type: string;
}

export interface DecodedCall {
  functionName: string;
  args: readonly unknown[];
  inputs: readonly DecodedCallInput[];
  selector: Hex; // 4-byte function selector
}

export interface DecodedLog {
  eventName: string;
  args: Record<string, unknown> | readonly unknown[];
  address: Address;
  logIndex: number;
}

export interface RawLog {
  address: Address;
  topics: readonly Hex[];
  data: Hex;
  logIndex: number;
}

export interface TransactionInfo {
  // Core (always present)
  hash: Hash;
  from: Address;
  to: Address | null;
  nonce: number;
  // Value
  valueWei: bigint;
  valueEth: string;
  // Status
  status: TransactionStatus;
  /** Whether the transaction's block is sealed. See {@link TransactionInclusion}. */
  inclusion: TransactionInclusion;
  // Block info (null when pending; blockHash is also null when preconfirmed)
  blockNumber: bigint | null;
  blockHash: Hash | null;
  // Timestamp (null when pending)
  timestamp: bigint | null;
  datetime: string | null;
  // Gas (gasUsed null when pending)
  gasLimit: bigint;
  gasUsed: bigint | null;
  effectiveGasPrice: bigint | null;
  // Calldata
  data: Hex;
  decodedCall: DecodedCall | null;
  // Logs (null when pending)
  logs: Array<DecodedLog | RawLog> | null;
}
