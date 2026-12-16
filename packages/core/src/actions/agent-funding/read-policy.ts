import type { GIWAReadClient } from '../../client/types';
import type { Address } from 'viem';
import type { FundingPolicy, GetPolicyParams, RemainingBudget } from './types';
import { agentFundingAbi } from './abi';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';

/**
 * Verify that a human wallet has delegated via EIP-7702.
 * EIP-7702 delegated EOAs have code starting with 0xef0100
 * (3-byte prefix followed by the 20-byte delegated contract address).
 */
export async function checkDelegation(
  client: GIWAReadClient,
  humanWallet: Address,
): Promise<void> {
  const code = await client.publicClient.getCode({ address: humanWallet });
  if (!code || !code.startsWith('0xef0100')) {
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_DELEGATION_MISSING,
      message: 'Human wallet has not delegated via EIP-7702.',
      details: { humanWallet },
    });
  }
}

/**
 * Read a funding policy from the human wallet's delegated contract.
 */
export async function getPolicy(
  client: GIWAReadClient,
  params: GetPolicyParams,
): Promise<FundingPolicy> {
  const p = await client.publicClient.readContract({
    address: params.humanWallet,
    abi: agentFundingAbi,
    functionName: 'getPolicy',
    args: [params.policyId],
  });

  return {
    enabled: p.enabled,
    agentWallet: p.agentWallet,
    token: p.token,
    perTxCapE8: p.perTxCapE8,
    periodCapE8: p.periodCapE8,
    period: Number(p.period),
    validAfter: Number(p.validAfter),
    validUntil: Number(p.validUntil),
    maxOracleAge: Number(p.maxOracleAge),
    oracleMode: Number(p.oracleMode),
    priceFeed: p.priceFeed,
    recipientFixedToAgent: p.recipientFixedToAgent,
    emergencyStopped: p.emergencyStopped,
  };
}

/**
 * Read the next expected agent nonce for a policy.
 */
export async function getAgentNonce(
  client: GIWAReadClient,
  params: GetPolicyParams,
): Promise<bigint> {
  return client.publicClient.readContract({
    address: params.humanWallet,
    abi: agentFundingAbi,
    functionName: 'getAgentNonce',
    args: [params.policyId],
  });
}

/**
 * Read how much notional (E8) has been spent in the current period.
 */
export async function getUsedInCurrentPeriod(
  client: GIWAReadClient,
  params: GetPolicyParams,
): Promise<bigint> {
  return client.publicClient.readContract({
    address: params.humanWallet,
    abi: agentFundingAbi,
    functionName: 'getUsedInCurrentPeriod',
    args: [params.policyId],
  });
}

/**
 * Get the remaining budget for the current period.
 */
export async function getRemainingBudget(
  client: GIWAReadClient,
  params: GetPolicyParams,
): Promise<RemainingBudget> {
  const [policy, usedE8] = await Promise.all([
    getPolicy(client, params),
    getUsedInCurrentPeriod(client, params),
  ]);

  const remaining = policy.periodCapE8 > usedE8 ? policy.periodCapE8 - usedE8 : 0n;

  return {
    periodCapE8: policy.periodCapE8,
    usedE8,
    remainingE8: remaining,
    policy,
  };
}

