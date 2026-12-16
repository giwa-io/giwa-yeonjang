import type { Abi } from 'viem';

/**
 * ABI subset of GIWAAgentFundingAccount used by the agent-side SDK.
 */
export const agentFundingAbi = [
  // ── Agent Functions ──
  {
    name: 'fundAgent',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'policyId', type: 'bytes32' },
      { name: 'recipient', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'maxNotionalE8', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
      { name: 'agentSig', type: 'bytes' },
    ],
    outputs: [],
  },

  // ── View Functions ──
  {
    name: 'getPolicy',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'policyId', type: 'bytes32' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'enabled', type: 'bool' },
          { name: 'agentWallet', type: 'address' },
          { name: 'token', type: 'address' },
          { name: 'perTxCapE8', type: 'uint256' },
          { name: 'periodCapE8', type: 'uint256' },
          { name: 'period', type: 'uint48' },
          { name: 'validAfter', type: 'uint48' },
          { name: 'validUntil', type: 'uint48' },
          { name: 'maxOracleAge', type: 'uint32' },
          { name: 'oracleMode', type: 'uint8' },
          { name: 'priceFeed', type: 'address' },
          { name: 'recipientFixedToAgent', type: 'bool' },
          { name: 'emergencyStopped', type: 'bool' },
        ],
      },
    ],
  },
  {
    name: 'getAgentNonce',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'policyId', type: 'bytes32' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    name: 'getUsedInCurrentPeriod',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'policyId', type: 'bytes32' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const satisfies Abi;
