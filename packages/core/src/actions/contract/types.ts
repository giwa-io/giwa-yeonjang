import type { Abi, Address, Hash, TransactionReceipt } from 'viem';

/**
 * Parameters for reading a contract value.
 *
 * Supports three ABI resolution strategies (flat interface with runtime validation):
 * 1. `signature` — human-readable function signature (e.g. "balanceOf(address)")
 * 2. `abi` + `functionName` — standard ABI JSON with explicit function name
 * 3. `autoResolve: true` — fetch ABI from Blockscout on the fly
 */
export interface ReadContractParams {
  /** Target contract address. */
  address: Address;

  /** Standard ABI JSON array. Used with `functionName`. */
  abi?: Abi;

  /** Function name to call (when providing `abi`). */
  functionName?: string;

  /** Human-readable function signature, e.g. "balanceOf(address)". */
  signature?: string;

  /** Arguments to pass to the function call. */
  args?: unknown[];

  /** When true, resolves ABI from Blockscout if no abi/signature provided. */
  autoResolve?: boolean;
}

/**
 * Parameters for writing to a contract (state-changing call).
 *
 * Extends ReadContractParams with an additional `value` field for payable functions.
 */
export interface WriteContractParams extends ReadContractParams {
  /** ETH value to send (for payable functions), in wei. If omitted, no ETH is sent. */
  value?: bigint;
}

/**
 * Result of a contract write operation.
 */
export interface ContractWriteResult {
  /** Transaction hash. */
  hash: Hash;

  /** Transaction receipt. */
  receipt: TransactionReceipt;

  /**
   * Set for a smart-account call: the UserOperation that was submitted. `hash` is
   * the bundle transaction that carried it, which can hold other operations too —
   * this is the key to this one (`eth_getUserOperationReceipt`, or its
   * `UserOperationEvent` in the bundle's logs).
   */
  userOpHash?: Hash;
}
