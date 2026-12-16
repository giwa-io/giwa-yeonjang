import {
  keccak256,
  toHex,
  hashTypedData,
  encodeAbiParameters,
  type Address,
  type Hex,
  type LocalAccount,
} from 'viem';

/**
 * EIP-712 constants matching GIWAAgentFundingAccount.sol.
 *
 * The contract uses a 3-layer pattern:
 *   digest = keccak256("\x19\x01" || domainSep || keccak256(MESSAGE_TYPEHASH, innerHash))
 * where innerHash = keccak256(abi.encode(AGENT_FUND_TYPEHASH, ...fields)).
 */

const DOMAIN_NAME = 'GIWAAgentFunding';
const DOMAIN_VERSION = 'v1.0.0';

const AGENT_FUND_TYPEHASH = keccak256(
  toHex(
    'AgentFundRequest(bytes32 policyId,address recipient,address token,uint256 amount,uint256 maxNotionalE8,uint256 nonce,uint256 deadline,uint256 chainId,address humanWallet)',
  ),
);

/** GIWASmartWalletMessage(bytes32 hash) — the 3rd-layer wrapper. */
const MESSAGE_WRAPPER_TYPES = {
  GIWASmartWalletMessage: [{ name: 'hash', type: 'bytes32' }],
} as const;

export interface SignFundAgentRequestParams {
  humanWallet: Address;
  chainId: number;
  policyId: Hex;
  recipient: Address;
  token: Address;
  amount: bigint;
  maxNotionalE8: bigint;
  nonce: bigint;
  deadline: bigint;
}

/**
 * Parameters for signing a fund request when the agent uses a Smart Account (EIP-1271).
 */
export interface SignFundAgentRequestForSAParams extends SignFundAgentRequestParams {
  /** The Smart Account address (registered as policy.agentWallet). */
  smartAccountAddress: Address;
}

/** Compute the AgentFundRequest inner struct hash (shared by EOA and SA signing). */
function computeInnerHash(params: SignFundAgentRequestParams): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: 'bytes32' },
        { type: 'bytes32' },
        { type: 'address' },
        { type: 'address' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'address' },
      ],
      [
        AGENT_FUND_TYPEHASH,
        params.policyId,
        params.recipient,
        params.token,
        params.amount,
        params.maxNotionalE8,
        params.nonce,
        params.deadline,
        BigInt(params.chainId),
        params.humanWallet,
      ],
    ),
  );
}

/** Build the AgentFunding EIP-712 domain for a given human wallet. */
function agentFundingDomain(chainId: number, humanWallet: Address) {
  return {
    name: DOMAIN_NAME,
    version: DOMAIN_VERSION,
    chainId,
    verifyingContract: humanWallet,
  } as const;
}

/**
 * Produce the EIP-712 signature an agent needs for `fundAgent()`.
 *
 * Mirrors the contract's `_hashAgentFundRequest()` → `_eip712Hash()` flow
 * (3-layer: inner struct → GIWASmartWalletMessage wrapper → domain).
 */
export async function signFundAgentRequest(
  signer: LocalAccount,
  params: SignFundAgentRequestParams,
): Promise<Hex> {
  const innerHash = computeInnerHash(params);

  return signer.signTypedData({
    domain: agentFundingDomain(params.chainId, params.humanWallet),
    types: MESSAGE_WRAPPER_TYPES,
    primaryType: 'GIWASmartWalletMessage',
    message: { hash: innerHash },
  });
}

/**
 * Produce an EIP-1271 compatible signature for `fundAgent()` when the agent
 * uses a GIWASmartAccount.
 *
 * The contract calls `SA.isValidSignature(digest, sig)`, and the SA re-wraps
 * the digest with its own EIP-712 domain. So the signing must account for this
 * double-wrapping:
 *
 * 1. innerHash = keccak256(AGENT_FUND_TYPEHASH, ...fields)
 * 2. agentFundingDigest = EIP-712 hash with AgentFunding domain
 * 3. Sign with SA's EIP-712 domain (GIWASmartWalletMessage wrapping agentFundingDigest)
 * 4. Wrap in SignatureWrapper(ownerIndex=0, signatureData=rawSig)
 */
export async function signFundAgentRequestForSA(
  signer: LocalAccount,
  params: SignFundAgentRequestForSAParams,
): Promise<Hex> {
  const innerHash = computeInnerHash(params);

  // Compute AgentFunding digest (what the contract computes via _hashAgentFundRequest)
  const agentFundingDigest = hashTypedData({
    domain: agentFundingDomain(params.chainId, params.humanWallet),
    types: MESSAGE_WRAPPER_TYPES,
    primaryType: 'GIWASmartWalletMessage',
    message: { hash: innerHash },
  });

  // Sign with SA's EIP-712 domain (SA.isValidSignature wraps digest with its own domain)
  const rawSignature = await signer.signTypedData({
    domain: {
      name: 'GIWASmartAccount',
      version: 'v1.0.0',
      chainId: params.chainId,
      verifyingContract: params.smartAccountAddress,
    },
    types: MESSAGE_WRAPPER_TYPES,
    primaryType: 'GIWASmartWalletMessage',
    message: { hash: agentFundingDigest },
  });

  // Wrap in SignatureWrapper(ownerIndex=0, signatureData=rawSig)
  return encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { name: 'ownerIndex', type: 'uint256' },
          { name: 'signatureData', type: 'bytes' },
        ],
      },
    ],
    [{ ownerIndex: 0n, signatureData: rawSignature }],
  );
}
