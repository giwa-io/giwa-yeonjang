import type { Address, Hash, Hex, TransactionReceipt } from 'viem';

/** On-chain FundingPolicy struct from GIWAAgentFundingAccount. */
export interface FundingPolicy {
  enabled: boolean;
  agentWallet: Address;
  token: Address;
  perTxCapE8: bigint;
  periodCapE8: bigint;
  period: number;
  validAfter: number;
  validUntil: number;
  maxOracleAge: number;
  oracleMode: number;
  priceFeed: Address;
  recipientFixedToAgent: boolean;
  emergencyStopped: boolean;
}

/** Parameters for requesting funds from a human wallet. */
export interface FundAgentParams {
  /** Human's 7702-delegated EOA address (where policy is registered). */
  humanWallet: Address;
  /** keccak256 of the policy name. */
  policyId: Hex;
  /** Recipient address (usually agent's own address). */
  recipient: Address;
  /** Amount in wei to request. */
  amount: bigint;
  /** Slippage protection in E8 notation. 0n = unlimited. */
  maxNotionalE8: bigint;
  /** Unix timestamp deadline. */
  deadline: bigint;
}

/** Result of a successful fundAgent call. */
export interface FundAgentResult {
  hash: Hash;
  receipt: TransactionReceipt;
  /**
   * Set for a smart-account call: the UserOperation that was submitted. `hash` is
   * the bundle transaction that carried it, which can hold other operations too —
   * this is the key to this one (`eth_getUserOperationReceipt`, or its
   * `UserOperationEvent` in the bundle's logs).
   */
  userOpHash?: Hash;
  policyId: Hex;
  amount: bigint;
}

/** Parameters for reading policy info. */
export interface GetPolicyParams {
  humanWallet: Address;
  policyId: Hex;
}

/** Remaining budget in the current period. */
export interface RemainingBudget {
  periodCapE8: bigint;
  usedE8: bigint;
  remainingE8: bigint;
  policy: FundingPolicy;
}
