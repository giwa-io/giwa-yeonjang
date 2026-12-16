import { describe, it, expect, vi, afterEach } from 'vitest';
import { keccak256, toHex } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import {
  getPolicy,
  getAgentNonce,
  getUsedInCurrentPeriod,
  getRemainingBudget,
  checkDelegation,
} from '../../../src/actions/agent-funding/read-policy';
import { createMockReadClient } from '../../helpers/mock-transport';

const HUMAN_WALLET = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const AGENT_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as const;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;
const POLICY_ID = keccak256(toHex('test-policy'));
const PRICE_FEED = '0xE94c9f9A1893f23be38A5C0394E46Ac05e8a5f8C' as const;

/** Default mock policy matching on-chain struct shape. */
function mockPolicyResult() {
  return {
    enabled: true,
    agentWallet: AGENT_WALLET,
    token: ZERO_ADDRESS,
    perTxCapE8: 100000000n, // 1 USD
    periodCapE8: 10000000000n, // 100 USD
    period: 86400,
    validAfter: 0,
    validUntil: 2000000000,
    maxOracleAge: 3600,
    oracleMode: 0,
    priceFeed: PRICE_FEED,
    recipientFixedToAgent: true,
    emergencyStopped: false,
  };
}

/**
 * Create a mock read client that returns encoded contract results.
 * Uses eth_call handler since readContract goes through eth_call internally.
 */
function createPolicyClient(policyOverrides = {}) {
  const client = createMockReadClient();
  const policy = { ...mockPolicyResult(), ...policyOverrides };

  vi.spyOn(client.publicClient, 'readContract').mockImplementation(
    async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case 'getPolicy':
          return policy;
        case 'getAgentNonce':
          return 5n;
        case 'getUsedInCurrentPeriod':
          return 3000000000n; // 30 USD used
        default:
          throw new Error(`Unexpected functionName: ${functionName}`);
      }
    },
  );

  return client;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('getPolicy', () => {
  it('should return a typed FundingPolicy', async () => {
    const client = createPolicyClient();

    const policy = await getPolicy(client, {
      humanWallet: HUMAN_WALLET,
      policyId: POLICY_ID,
    });

    expect(policy.enabled).toBe(true);
    expect(policy.agentWallet).toBe(AGENT_WALLET);
    expect(policy.token).toBe(ZERO_ADDRESS);
    expect(policy.perTxCapE8).toBe(100000000n);
    expect(policy.periodCapE8).toBe(10000000000n);
    expect(policy.period).toBe(86400);
    expect(policy.validAfter).toBe(0);
    expect(policy.validUntil).toBe(2000000000);
    expect(policy.maxOracleAge).toBe(3600);
    expect(policy.oracleMode).toBe(0);
    expect(policy.priceFeed).toBe(PRICE_FEED);
    expect(policy.recipientFixedToAgent).toBe(true);
    expect(policy.emergencyStopped).toBe(false);
  });

  it('should convert numeric fields to Number', async () => {
    const client = createPolicyClient();

    const policy = await getPolicy(client, {
      humanWallet: HUMAN_WALLET,
      policyId: POLICY_ID,
    });

    expect(typeof policy.period).toBe('number');
    expect(typeof policy.validAfter).toBe('number');
    expect(typeof policy.validUntil).toBe('number');
    expect(typeof policy.maxOracleAge).toBe('number');
    expect(typeof policy.oracleMode).toBe('number');
  });
});

describe('getAgentNonce', () => {
  it('should return the nonce as bigint', async () => {
    const client = createPolicyClient();

    const nonce = await getAgentNonce(client, {
      humanWallet: HUMAN_WALLET,
      policyId: POLICY_ID,
    });

    expect(nonce).toBe(5n);
  });
});

describe('getUsedInCurrentPeriod', () => {
  it('should return the used amount as bigint', async () => {
    const client = createPolicyClient();

    const used = await getUsedInCurrentPeriod(client, {
      humanWallet: HUMAN_WALLET,
      policyId: POLICY_ID,
    });

    expect(used).toBe(3000000000n);
  });
});

describe('getRemainingBudget', () => {
  it('should calculate remaining budget correctly', async () => {
    const client = createPolicyClient();

    const budget = await getRemainingBudget(client, {
      humanWallet: HUMAN_WALLET,
      policyId: POLICY_ID,
    });

    expect(budget.periodCapE8).toBe(10000000000n); // 100 USD
    expect(budget.usedE8).toBe(3000000000n); // 30 USD
    expect(budget.remainingE8).toBe(7000000000n); // 70 USD
    expect(budget.policy).toBeDefined();
    expect(budget.policy.enabled).toBe(true);
  });

  it('should return 0 remaining when fully spent', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockImplementation(
      async ({ functionName }: { functionName: string }) => {
        switch (functionName) {
          case 'getPolicy':
            return { ...mockPolicyResult(), periodCapE8: 10000000000n };
          case 'getUsedInCurrentPeriod':
            return 10000000000n; // fully spent
          default:
            throw new Error(`Unexpected: ${functionName}`);
        }
      },
    );

    const budget = await getRemainingBudget(client, {
      humanWallet: HUMAN_WALLET,
      policyId: POLICY_ID,
    });

    expect(budget.remainingE8).toBe(0n);
  });

  it('should handle overspend (used > cap) by returning 0', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockImplementation(
      async ({ functionName }: { functionName: string }) => {
        switch (functionName) {
          case 'getPolicy':
            return { ...mockPolicyResult(), periodCapE8: 10000000000n };
          case 'getUsedInCurrentPeriod':
            return 15000000000n; // overspent
          default:
            throw new Error(`Unexpected: ${functionName}`);
        }
      },
    );

    const budget = await getRemainingBudget(client, {
      humanWallet: HUMAN_WALLET,
      policyId: POLICY_ID,
    });

    expect(budget.remainingE8).toBe(0n);
  });
});

describe('checkDelegation', () => {
  it('should resolve when wallet has EIP-7702 delegation code', async () => {
    const client = createMockReadClient();
    // EIP-7702: 0xef0100 + 20-byte address
    vi.spyOn(client.publicClient, 'getCode').mockResolvedValue(
      `0xef0100${'ab'.repeat(20)}` as `0x${string}`,
    );

    await expect(checkDelegation(client, HUMAN_WALLET)).resolves.toBeUndefined();
  });

  it('should throw FUNDING_DELEGATION_MISSING when wallet has no code', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'getCode').mockResolvedValue(undefined);

    try {
      await checkDelegation(client, HUMAN_WALLET);
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_DELEGATION_MISSING);
    }
  });

  it('should throw FUNDING_DELEGATION_MISSING when wallet has non-delegated code', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'getCode').mockResolvedValue('0x6080604052' as `0x${string}`);

    try {
      await checkDelegation(client, HUMAN_WALLET);
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_DELEGATION_MISSING);
    }
  });
});
