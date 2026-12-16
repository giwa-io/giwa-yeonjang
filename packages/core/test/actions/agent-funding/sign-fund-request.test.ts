import { describe, it, expect } from 'vitest';
import { keccak256, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  signFundAgentRequest,
  signFundAgentRequestForSA,
} from '../../../src/actions/agent-funding/sign-fund-request';

// Well-known Hardhat account #0 (NOT a real secret)
const VALID_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const HUMAN_WALLET = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const RECIPIENT = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as const;
const SA_ADDRESS = '0x1234567890abcdef1234567890abcdef12345678' as const;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;
const CHAIN_ID = 91342;
const POLICY_ID = keccak256(toHex('test-policy'));
// Fixed far-future deadline — avoids flaky tests from Date.now() drift between calls
const FIXED_DEADLINE = 1893456000n; // 2030-01-01T00:00:00Z

function baseParams() {
  return {
    humanWallet: HUMAN_WALLET,
    chainId: CHAIN_ID,
    policyId: POLICY_ID,
    recipient: RECIPIENT,
    token: ZERO_ADDRESS,
    amount: 1000000000000000n, // 0.001 ETH
    maxNotionalE8: 0n,
    nonce: 0n,
    deadline: FIXED_DEADLINE,
  };
}

describe('signFundAgentRequest', () => {
  it('should produce a valid hex signature', async () => {
    const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
    const params = baseParams();

    const signature = await signFundAgentRequest(signer, params);

    expect(signature).toMatch(/^0x[0-9a-f]+$/i);
    // ECDSA signatures are 65 bytes = 130 hex chars + 0x prefix
    expect(signature.length).toBe(132);
  });

  it('should produce different signatures for different amounts', async () => {
    const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
    const params1 = baseParams();
    const params2 = { ...baseParams(), amount: 2000000000000000n };

    const sig1 = await signFundAgentRequest(signer, params1);
    const sig2 = await signFundAgentRequest(signer, params2);

    expect(sig1).not.toBe(sig2);
  });

  it('should produce different signatures for different nonces', async () => {
    const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
    const params1 = baseParams();
    const params2 = { ...baseParams(), nonce: 1n };

    const sig1 = await signFundAgentRequest(signer, params1);
    const sig2 = await signFundAgentRequest(signer, params2);

    expect(sig1).not.toBe(sig2);
  });

  it('should produce different signatures for different humanWallets', async () => {
    const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
    const params1 = baseParams();
    const params2 = {
      ...baseParams(),
      humanWallet: '0x90F79bf6EB2c4f870365E785982E1f101E93b906' as const,
    };

    const sig1 = await signFundAgentRequest(signer, params1);
    const sig2 = await signFundAgentRequest(signer, params2);

    expect(sig1).not.toBe(sig2);
  });

  it('should produce deterministic signatures for same params', async () => {
    const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
    const params = baseParams();

    const sig1 = await signFundAgentRequest(signer, params);
    const sig2 = await signFundAgentRequest(signer, params);

    expect(sig1).toBe(sig2);
  });
});

describe('signFundAgentRequestForSA', () => {
  it('should produce a valid ABI-encoded SignatureWrapper', async () => {
    const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
    const params = { ...baseParams(), smartAccountAddress: SA_ADDRESS };

    const signature = await signFundAgentRequestForSA(signer, params);

    expect(signature).toMatch(/^0x[0-9a-f]+$/i);
    // SignatureWrapper is ABI-encoded, so it's longer than a raw ECDSA sig
    expect(signature.length).toBeGreaterThan(132);
  });

  it('should differ from EOA signature for same params', async () => {
    const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
    const params = baseParams();
    const saParams = { ...params, smartAccountAddress: SA_ADDRESS };

    const eoaSig = await signFundAgentRequest(signer, params);
    const saSig = await signFundAgentRequestForSA(signer, saParams);

    expect(eoaSig).not.toBe(saSig);
  });

  it('should produce different signatures for different SA addresses', async () => {
    const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
    const params1 = { ...baseParams(), smartAccountAddress: SA_ADDRESS };
    const params2 = {
      ...baseParams(),
      smartAccountAddress: '0x90F79bf6EB2c4f870365E785982E1f101E93b906' as const,
    };

    const sig1 = await signFundAgentRequestForSA(signer, params1);
    const sig2 = await signFundAgentRequestForSA(signer, params2);

    expect(sig1).not.toBe(sig2);
  });

  it('should produce deterministic signatures for same params', async () => {
    const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
    const params = { ...baseParams(), smartAccountAddress: SA_ADDRESS };

    const sig1 = await signFundAgentRequestForSA(signer, params);
    const sig2 = await signFundAgentRequestForSA(signer, params);

    expect(sig1).toBe(sig2);
  });

  it('should contain ownerIndex=0 in the encoded wrapper', async () => {
    const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
    const params = { ...baseParams(), smartAccountAddress: SA_ADDRESS };

    const signature = await signFundAgentRequestForSA(signer, params);

    // Decode to verify ownerIndex = 0
    // First 32 bytes after 0x are the tuple offset, then ownerIndex (uint256)
    // ABI encoding: offset(32) + ownerIndex(32) + signatureData offset(32) + length + data
    // ownerIndex is at bytes 32..64 (positions 66..130 in hex string including 0x)
    const ownerIndexHex = '0x' + signature.slice(66, 130);
    expect(BigInt(ownerIndexHex)).toBe(0n);
  });
});
