import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { keccak256, toHex, BaseError } from 'viem';
import type { Address, Hash, Hex } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { privateKeyToAccount } from 'viem/accounts';

import { createMockGIWAClient, createMockSmartGIWAClient } from '../../helpers/mock-transport';
import { fundAgent } from '../../../src/actions/agent-funding/fund-agent';
import * as readPolicy from '../../../src/actions/agent-funding/read-policy';
import * as signFund from '../../../src/actions/agent-funding/sign-fund-request';
import * as execute from '../../../src/actions/execute';

// Well-known Hardhat account #0 (NOT a real secret)
const VALID_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const HUMAN_WALLET = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as Address;
const AGENT_WALLET = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Address; // Hardhat #0 (matches signer)
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Address;
const MOCK_SMART_ACCOUNT_ADDRESS = '0x1234567890abcdef1234567890abcdef12345678' as Address;
const POLICY_ID = keccak256(toHex('test-policy')) as Hex;
const MOCK_TX_HASH = ('0x' + 'ff'.repeat(32)) as Hash;
const PRICE_FEED = '0xE94c9f9A1893f23be38A5C0394E46Ac05e8a5f8C' as Address;

function mockPolicy(overrides = {}) {
  return {
    enabled: true,
    agentWallet: AGENT_WALLET,
    token: ZERO_ADDRESS,
    perTxCapE8: 100000000n,
    periodCapE8: 10000000000n,
    period: 86400,
    validAfter: 0,
    validUntil: 2000000000,
    maxOracleAge: 3600,
    oracleMode: 0,
    priceFeed: PRICE_FEED,
    recipientFixedToAgent: true,
    emergencyStopped: false,
    ...overrides,
  };
}

function baseFundParams() {
  return {
    humanWallet: HUMAN_WALLET,
    policyId: POLICY_ID,
    recipient: AGENT_WALLET,
    amount: 1000000000000000n, // 0.001 ETH
    maxNotionalE8: 0n,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 300),
  };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('fundAgent', () => {
  beforeEach(() => {
    // Default: delegation check passes. Override in delegation tests.
    vi.spyOn(readPolicy, 'checkDelegation').mockResolvedValue(undefined);
  });

  describe('policy validation', () => {
    it('should throw FUNDING_DELEGATION_MISSING when human wallet is not delegated', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'checkDelegation').mockRejectedValue(
        new GIWAError({
          code: GIWAErrorCode.FUNDING_DELEGATION_MISSING,
          message: 'Human wallet has not delegated via EIP-7702.',
        }),
      );

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_DELEGATION_MISSING);
      }
    });

    it('should throw FUNDING_DELEGATION_MISSING when delegated to a non-GIWAAgentFunding contract', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockRejectedValue(new Error('execution reverted'));

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_DELEGATION_MISSING);
      }
    });

    it('should throw FUNDING_POLICY_NOT_FOUND when policy was never created', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({
        agentWallet: ZERO_ADDRESS,
        enabled: false,
      }));

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_POLICY_NOT_FOUND);
      }
    });

    it('should throw FUNDING_AGENT_MISMATCH when EOA signer does not match policy agentWallet', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
      const wrongAgent = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Address;

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({ agentWallet: wrongAgent }));

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_AGENT_MISMATCH);
        expect((error as GIWAError).message).toContain(signer.address);
      }
    });

    it('should throw FUNDING_AGENT_MISMATCH when SA address does not match policy agentWallet', async () => {
      const client = createMockSmartGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
      const wrongAgent = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Address;

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({ agentWallet: wrongAgent }));

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_AGENT_MISMATCH);
      }
    });

    it('should throw FUNDING_POLICY_INACTIVE when policy is disabled', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({ enabled: false }));

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_POLICY_INACTIVE);
      }
    });

    it('should throw FUNDING_POLICY_INACTIVE when validAfter is in the future', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
      const futureTime = Math.floor(Date.now() / 1000) + 86400;

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({ validAfter: futureTime }));

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_POLICY_INACTIVE);
        expect((error as GIWAError).message).toContain('not yet active');
      }
    });

    it('should throw FUNDING_POLICY_INACTIVE when validUntil is in the past', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
      const pastTime = Math.floor(Date.now() / 1000) - 86400;

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({ validUntil: pastTime }));

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_POLICY_INACTIVE);
        expect((error as GIWAError).message).toContain('expired');
      }
    });

    it('should throw FUNDING_POLICY_INACTIVE when emergencyStopped is true', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({ emergencyStopped: true }));

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_POLICY_INACTIVE);
        expect((error as GIWAError).message).toContain('emergency');
      }
    });

    it('should throw FUNDING_REQUEST_FAILED when deadline has already passed', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
      const expiredDeadline = BigInt(Math.floor(Date.now() / 1000) - 60);

      try {
        await fundAgent(client, signer, { ...baseFundParams(), deadline: expiredDeadline });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_REQUEST_FAILED);
        expect((error as GIWAError).message).toContain('Deadline');
      }
    });

    it('should match agentWallet case-insensitively', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
      // Use lowercase version of the signer address
      const lowercaseAgent = signer.address.toLowerCase() as Address;

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({ agentWallet: lowercaseAgent }));
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);
      vi.spyOn(signFund, 'signFundAgentRequest').mockResolvedValue(
        '0x' + 'aa'.repeat(65) as Hex,
      );
      vi.spyOn(execute, 'executeCall').mockResolvedValue({
        hash: MOCK_TX_HASH,
        receipt: { status: 'success' } as never,
      });

      const result = await fundAgent(client, signer, baseFundParams());
      expect(result.hash).toBe(MOCK_TX_HASH);
    });

    it('should throw FUNDING_DELEGATION_MISSING when getAgentNonce fails with non-GIWAError', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy());
      vi.spyOn(readPolicy, 'getAgentNonce').mockRejectedValue(new Error('execution reverted'));

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_DELEGATION_MISSING);
      }
    });

    it('should re-throw GIWAError from getAgentNonce as-is', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
      const customError = new GIWAError({
        code: GIWAErrorCode.FUNDING_POLICY_INACTIVE,
        message: 'nonce read failed',
      });

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy());
      vi.spyOn(readPolicy, 'getAgentNonce').mockRejectedValue(customError);

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBe(customError);
      }
    });
  });

  describe('EOA path', () => {
    it('should sign with signFundAgentRequest and execute', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy());
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);
      const signSpy = vi.spyOn(signFund, 'signFundAgentRequest').mockResolvedValue(
        '0x' + 'aa'.repeat(65) as Hex,
      );
      vi.spyOn(execute, 'executeCall').mockResolvedValue({
        hash: MOCK_TX_HASH,
        receipt: { status: 'success' } as never,
      });

      const result = await fundAgent(client, signer, baseFundParams());

      expect(signSpy).toHaveBeenCalledOnce();
      expect(result.hash).toBe(MOCK_TX_HASH);
      expect(result.policyId).toBe(POLICY_ID);
      expect(result.amount).toBe(1000000000000000n);
    });

    it('should pass correct params to signFundAgentRequest', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
      const params = baseFundParams();

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy());
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(3n);
      const signSpy = vi.spyOn(signFund, 'signFundAgentRequest').mockResolvedValue(
        '0x' + 'aa'.repeat(65) as Hex,
      );
      vi.spyOn(execute, 'executeCall').mockResolvedValue({
        hash: MOCK_TX_HASH,
        receipt: { status: 'success' } as never,
      });

      await fundAgent(client, signer, params);

      expect(signSpy).toHaveBeenCalledWith(signer, expect.objectContaining({
        humanWallet: HUMAN_WALLET,
        policyId: POLICY_ID,
        recipient: AGENT_WALLET,
        token: ZERO_ADDRESS,
        amount: params.amount,
        maxNotionalE8: 0n,
        nonce: 3n,
        deadline: params.deadline,
      }));
    });
  });

  describe('SmartAccount path', () => {
    it('should sign with signFundAgentRequestForSA when bundlerClient exists', async () => {
      const client = createMockSmartGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({ agentWallet: MOCK_SMART_ACCOUNT_ADDRESS }));
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);
      const signSASpy = vi.spyOn(signFund, 'signFundAgentRequestForSA').mockResolvedValue(
        '0x' + 'bb'.repeat(100) as Hex,
      );
      const USER_OP_HASH = ('0x' + '9a'.repeat(32)) as Hex;
      vi.spyOn(execute, 'executeCall').mockResolvedValue({
        hash: MOCK_TX_HASH,
        receipt: { status: 'success' } as never,
        userOpHash: USER_OP_HASH,
      });

      const result = await fundAgent(client, signer, baseFundParams());

      expect(signSASpy).toHaveBeenCalledOnce();
      expect(result.hash).toBe(MOCK_TX_HASH);
      expect(result.userOpHash).toBe(USER_OP_HASH);
    });

    it('names the UserOperation when it failed inside a successful bundle', async () => {
      // fund request --factory: nothing was paid, and `tx get` on the bundle hash
      // shows success — the userOpHash is what identifies the failed request.
      const client = createMockSmartGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);
      const USER_OP = ('0x' + '44'.repeat(32)) as Hex;

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({ agentWallet: MOCK_SMART_ACCOUNT_ADDRESS }));
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);
      vi.spyOn(signFund, 'signFundAgentRequestForSA').mockResolvedValue('0x' + 'bb'.repeat(100) as Hex);
      vi.spyOn(execute, 'executeCall').mockResolvedValue({
        hash: MOCK_TX_HASH,
        receipt: { status: 'reverted' } as never,
        userOpHash: USER_OP,
      });

      const error = await fundAgent(client, signer, baseFundParams()).catch((e) => e);
      expect(error.code).toBe(GIWAErrorCode.FUNDING_REQUEST_FAILED);
      expect(error.details).toEqual({ hash: MOCK_TX_HASH, userOpHash: USER_OP });
      expect(error.message).toContain(`Fund request failed: UserOperation ${USER_OP} reverted inside bundle transaction`);
    });

    it('should pass smartAccountAddress to signFundAgentRequestForSA', async () => {
      const client = createMockSmartGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy({ agentWallet: MOCK_SMART_ACCOUNT_ADDRESS }));
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);
      const signSASpy = vi.spyOn(signFund, 'signFundAgentRequestForSA').mockResolvedValue(
        '0x' + 'bb'.repeat(100) as Hex,
      );
      vi.spyOn(execute, 'executeCall').mockResolvedValue({
        hash: MOCK_TX_HASH,
        receipt: { status: 'success' } as never,
      });

      await fundAgent(client, signer, baseFundParams());

      expect(signSASpy).toHaveBeenCalledWith(signer, expect.objectContaining({
        smartAccountAddress: client.address,
      }));
    });

    it('should throw CLIENT_MISSING_ACCOUNT when client.address is undefined', async () => {
      const client = createMockSmartGIWAClient();
      (client as { address: undefined }).address = undefined;
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy());
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CLIENT_MISSING_ACCOUNT);
      }
    });
  });

  describe('execution', () => {
    it('should call executeCall with correct calldata targeting humanWallet', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy());
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);
      vi.spyOn(signFund, 'signFundAgentRequest').mockResolvedValue(
        '0x' + 'aa'.repeat(65) as Hex,
      );
      const executeSpy = vi.spyOn(execute, 'executeCall').mockResolvedValue({
        hash: MOCK_TX_HASH,
        receipt: { status: 'success' } as never,
      });

      await fundAgent(client, signer, baseFundParams());

      expect(executeSpy).toHaveBeenCalledWith(client, expect.objectContaining({
        to: HUMAN_WALLET,
        value: 0n,
      }));
      // data should be encoded fundAgent calldata
      const callArgs = executeSpy.mock.calls[0][1];
      expect(callArgs.data).toMatch(/^0x/);
    });

    it('should throw FUNDING_REQUEST_FAILED on reverted receipt', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy());
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);
      vi.spyOn(signFund, 'signFundAgentRequest').mockResolvedValue(
        '0x' + 'aa'.repeat(65) as Hex,
      );
      vi.spyOn(execute, 'executeCall').mockResolvedValue({
        hash: MOCK_TX_HASH,
        receipt: { status: 'reverted' } as never,
      });

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_REQUEST_FAILED);
      }
    });

    it('should throw FUNDING_REQUEST_FAILED on unexpected error', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy());
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);
      vi.spyOn(signFund, 'signFundAgentRequest').mockResolvedValue(
        '0x' + 'aa'.repeat(65) as Hex,
      );
      vi.spyOn(execute, 'executeCall').mockRejectedValue(new Error('network error'));

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_REQUEST_FAILED);
      }
    });

    it('should wrap non-Error thrown values without cause', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy());
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);
      vi.spyOn(signFund, 'signFundAgentRequest').mockResolvedValue(
        '0x' + 'aa'.repeat(65) as Hex,
      );
      vi.spyOn(execute, 'executeCall').mockRejectedValue('string error');

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_REQUEST_FAILED);
        expect((error as GIWAError).cause).toBeUndefined();
      }
    });

    it('should re-throw GIWAError as-is', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      const customError = new GIWAError({
        code: GIWAErrorCode.FUNDING_POLICY_INACTIVE,
        message: 'custom',
      });
      vi.spyOn(readPolicy, 'getPolicy').mockRejectedValue(customError);

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBe(customError);
      }
    });

    it('should include BaseError.shortMessage when viem BaseError is thrown', async () => {
      const client = createMockGIWAClient();
      const signer = privateKeyToAccount(VALID_PRIVATE_KEY);

      vi.spyOn(readPolicy, 'getPolicy').mockResolvedValue(mockPolicy());
      vi.spyOn(readPolicy, 'getAgentNonce').mockResolvedValue(0n);
      vi.spyOn(signFund, 'signFundAgentRequest').mockResolvedValue(
        '0x' + 'aa'.repeat(65) as Hex,
      );

      const baseError = new BaseError('Execution reverted', { name: 'ContractFunctionExecutionError' });
      vi.spyOn(execute, 'executeCall').mockRejectedValue(baseError);

      try {
        await fundAgent(client, signer, baseFundParams());
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.FUNDING_REQUEST_FAILED);
        expect((error as GIWAError).message).toContain('Fund request failed:');
        expect((error as GIWAError).cause).toBe(baseError);
      }
    });
  });
});
