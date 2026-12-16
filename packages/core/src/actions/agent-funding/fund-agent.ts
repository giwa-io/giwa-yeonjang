import { encodeFunctionData, zeroAddress, BaseError, type Address, type LocalAccount } from 'viem';

import type { GIWAClient } from '../../client/types';
import type { FundAgentParams, FundAgentResult } from './types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { agentFundingAbi } from './abi';
import { getPolicy, getAgentNonce, checkDelegation } from './read-policy';
import { signFundAgentRequest, signFundAgentRequestForSA } from './sign-fund-request';
import { executeCall, revertedCall } from '../execute';

/**
 * Request funds from a human wallet's AgentFunding policy.
 *
 * 1. Reads the policy and current nonce from the human wallet.
 * 2. Signs an EIP-712 AgentFundRequest with the agent's key.
 *    - EOA client: raw ECDSA signature
 *    - SmartAccount client: EIP-1271 wrapped signature (SignatureWrapper)
 * 3. Sends the fundAgent() transaction (EOA tx or UserOp via bundler).
 */
export async function fundAgent(
  client: GIWAClient,
  signer: LocalAccount,
  params: FundAgentParams,
): Promise<FundAgentResult> {
  const isSmartAccount = !!client.bundlerClient;

  // Fail fast if SA address is missing — before any RPC calls
  if (isSmartAccount && !client.address) {
    throw new GIWAError({
      code: GIWAErrorCode.CLIENT_MISSING_ACCOUNT,
      message: 'Smart account address is required for SA signing.',
    });
  }

  // Fail fast if deadline has already passed — saves gas
  if (params.deadline < BigInt(Math.floor(Date.now() / 1000))) {
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_REQUEST_FAILED,
      message: 'Deadline has already passed.',
      details: { deadline: params.deadline },
    });
  }

  // 0. Verify EIP-7702 delegation
  await checkDelegation(client, params.humanWallet);

  // 1. Read policy to get token address
  // If the delegated contract is not a valid GIWAAgentFunding implementation,
  // readContract will fail — surface it as FUNDING_DELEGATION_MISSING.
  const policy = await getPolicy(client, {
    humanWallet: params.humanWallet,
    policyId: params.policyId,
  }).catch((err) => {
    if (err instanceof GIWAError) throw err;
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_DELEGATION_MISSING,
      message: 'Human wallet is not delegated to a valid GIWAAgentFunding contract.',
      details: { humanWallet: params.humanWallet },
    });
  });

  if (policy.agentWallet === zeroAddress) {
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_POLICY_NOT_FOUND,
      message: 'No funding policy registered for this policyId.',
      details: { policyId: params.policyId },
    });
  }

  // Verify the signer matches the registered agent wallet
  const expectedAgent = isSmartAccount ? (client.address as Address) : signer.address;
  if (policy.agentWallet.toLowerCase() !== expectedAgent.toLowerCase()) {
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_AGENT_MISMATCH,
      message: `Signer address ${expectedAgent} does not match policy's registered agent wallet ${policy.agentWallet}.`,
      details: { expected: policy.agentWallet, actual: expectedAgent },
    });
  }

  if (!policy.enabled) {
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_POLICY_INACTIVE,
      message: 'Funding policy is not active.',
      details: { policyId: params.policyId },
    });
  }

  const nowSec = Math.floor(Date.now() / 1000);

  if (policy.validAfter > 0 && nowSec < policy.validAfter) {
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_POLICY_INACTIVE,
      message: 'Funding policy is not yet active.',
      details: { policyId: params.policyId, validAfter: policy.validAfter },
    });
  }

  if (policy.validUntil > 0 && nowSec > policy.validUntil) {
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_POLICY_INACTIVE,
      message: 'Funding policy has expired.',
      details: { policyId: params.policyId, validUntil: policy.validUntil },
    });
  }

  if (policy.emergencyStopped) {
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_POLICY_INACTIVE,
      message: 'Funding policy is emergency stopped.',
      details: { policyId: params.policyId },
    });
  }

  // 2. Read current nonce
  const nonce = await getAgentNonce(client, {
    humanWallet: params.humanWallet,
    policyId: params.policyId,
  }).catch((err) => {
    if (err instanceof GIWAError) throw err;
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_DELEGATION_MISSING,
      message: 'Human wallet is not delegated to a valid GIWAAgentFunding contract.',
      details: { humanWallet: params.humanWallet },
    });
  });

  try {
    // 3. Sign the fund request
    const agentSig = isSmartAccount
      ? await signFundAgentRequestForSA(signer, {
          humanWallet: params.humanWallet,
          chainId: client.chain.id,
          policyId: params.policyId,
          recipient: params.recipient,
          token: policy.token,
          amount: params.amount,
          maxNotionalE8: params.maxNotionalE8,
          nonce,
          deadline: params.deadline,
          smartAccountAddress: client.address as Address,
        })
      : await signFundAgentRequest(signer, {
          humanWallet: params.humanWallet,
          chainId: client.chain.id,
          policyId: params.policyId,
          recipient: params.recipient,
          token: policy.token,
          amount: params.amount,
          maxNotionalE8: params.maxNotionalE8,
          nonce,
          deadline: params.deadline,
        });

    // 4. Encode calldata
    const data = encodeFunctionData({
      abi: agentFundingAbi,
      functionName: 'fundAgent',
      args: [
        params.policyId,
        params.recipient,
        params.amount,
        params.maxNotionalE8,
        nonce,
        params.deadline,
        agentSig,
      ],
    });

    // 5. Execute (routes to EOA tx or UserOp automatically)
    const result = await executeCall(client, {
      to: params.humanWallet,
      value: 0n,
      data,
    });
    const { hash, receipt } = result;

    if (receipt.status === 'reverted') {
      const reverted = revertedCall(result, 'Fund request', 'fundAgent transaction reverted.');
      throw new GIWAError({
        code: GIWAErrorCode.FUNDING_REQUEST_FAILED,
        message: reverted.message,
        details: reverted.details,
      });
    }

    return {
      hash,
      receipt,
      ...(result.userOpHash && { userOpHash: result.userOpHash }),
      policyId: params.policyId,
      amount: params.amount,
    };
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.FUNDING_REQUEST_FAILED,
      message: error instanceof BaseError
        ? `Fund request failed: ${error.shortMessage}`
        : 'Failed to request funds from human wallet.',
      cause: error instanceof Error ? error : undefined,
      details: { humanWallet: params.humanWallet, policyId: params.policyId },
    });
  }
}
