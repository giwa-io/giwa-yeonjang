import type { Address, Hash, TransactionReceipt } from 'viem';

/**
 * Parameters for transferring native ETH.
 *
 * The `amount` field accepts either a raw `bigint` (in wei) or a `string`
 * representing the ETH value (e.g. `"1.5"`), which is converted internally
 * via viem's `parseEther`.
 *
 * @example
 * ```ts
 * const params: TransferEthParams = {
 *   to: '0x70997970c51812dc3a010c7d01b50e0d17dc79c8',
 *   amount: '1.0', // 1 ETH
 * };
 * ```
 */
export interface TransferEthParams {
  /** Recipient address. */
  to: Address;

  /**
   * Transfer amount.
   * - `bigint`: raw wei value (e.g. `1000000000000000000n` for 1 ETH)
   * - `string`: human-readable ETH value converted via `parseEther` (e.g. `"1.0"`)
   */
  amount: bigint | string;
}

/**
 * Parameters for transferring an ERC-20 token.
 *
 * The `amount` field accepts either a raw `bigint` (in the token's smallest
 * unit) or a `string` representing the human-readable value (e.g. `"1.5"`),
 * which is converted internally by reading the token's `decimals()` and
 * applying `parseUnits`.
 *
 * @example
 * ```ts
 * const params: TransferErc20Params = {
 *   token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC
 *   to: '0x70997970c51812dc3a010c7d01b50e0d17dc79c8',
 *   amount: '1.5', // 1.5 USDC — decimals fetched automatically
 * };
 * ```
 */
export interface TransferErc20Params {
  /** ERC-20 token contract address. */
  token: Address;

  /** Recipient address. */
  to: Address;

  /**
   * Transfer amount.
   * - `bigint`: raw token amount in the token's smallest unit
   * - `string`: human-readable value converted via on-chain `decimals()` + `parseUnits`
   */
  amount: bigint | string;
}

/**
 * Result of a successful transfer (ETH or ERC-20).
 *
 * Contains the transaction hash, the full receipt (including OP Stack L1 fee
 * fields like `l1Fee`, `l1GasUsed`, `l1GasPrice`, `l1FeeScalar` on supported
 * chains), and convenience fields for sender and recipient addresses.
 */
export interface TransferResult {
  /** Transaction hash. */
  hash: Hash;

  /**
   * Full transaction receipt.
   * On OP Stack chains the receipt includes L1 fee fields automatically.
   */
  receipt: TransactionReceipt;

  /**
   * Set for a smart-account call: the UserOperation that was submitted. `hash` is
   * the bundle transaction that carried it, which can hold other operations too —
   * this is the key to this one (`eth_getUserOperationReceipt`, or its
   * `UserOperationEvent` in the bundle's logs).
   */
  userOpHash?: Hash;

  /** Sender address (convenience field). */
  from: Address;

  /** Recipient address (convenience field). */
  to: Address;
}
