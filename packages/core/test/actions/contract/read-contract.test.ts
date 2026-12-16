import { describe, it, expect, vi } from 'vitest';
import { encodeFunctionResult, parseAbi, BaseError } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { createMockGIWAClient } from '../../helpers/mock-transport';
import { readContract } from '../../../src/actions/contract/read-contract';

// Mock resolveABI for autoResolve tests
vi.mock('../../../src/actions/abi/resolve-abi', () => ({
  resolveABI: vi.fn().mockResolvedValue(null),
}));

import { resolveABI } from '../../../src/actions/abi/resolve-abi';

// Well-known addresses
const VALID_CONTRACT = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const VALID_ACCOUNT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

// Standard ERC-20 ABI for testing
const erc20Abi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function name() view returns (string)',
]);

/**
 * Helper: Create a mock client whose eth_call returns ABI-encoded data.
 */
function createReadClient(ethCallReturn: string) {
  return createMockGIWAClient({
    eth_call: () => ethCallReturn,
  });
}

describe('readContract', () => {
  // ── Signature path ────────────────────────────────────────────────

  describe('signature param', () => {
    it('should parse signature, call publicClient.readContract, and return decoded value', async () => {
      const encoded = encodeFunctionResult({
        abi: erc20Abi,
        functionName: 'balanceOf',
        result: 1000000n,
      });
      const client = createReadClient(encoded);

      // Use full-form signature with return type so viem decodes the result
      const result = await readContract(client, {
        address: VALID_CONTRACT,
        signature: 'function balanceOf(address) view returns (uint256)',
        args: [VALID_ACCOUNT],
      });

      expect(result).toBe(1000000n);
    });

    it('should handle shorthand signature (no return type specified)', async () => {
      const encoded = encodeFunctionResult({
        abi: erc20Abi,
        functionName: 'balanceOf',
        result: 1000000n,
      });
      const client = createReadClient(encoded);

      // Shorthand without returns — viem's readContract still executes the call
      // but returns undefined since no output types are defined in the parsed ABI
      const result = await readContract(client, {
        address: VALID_CONTRACT,
        signature: 'balanceOf(address)',
        args: [VALID_ACCOUNT],
      });

      // Call succeeded but no outputs to decode
      expect(result).toBeUndefined();
    });

    it('should handle full-form signature with returns', async () => {
      const encoded = encodeFunctionResult({
        abi: erc20Abi,
        functionName: 'name',
        result: 'USD Coin',
      });
      const client = createReadClient(encoded);

      const result = await readContract(client, {
        address: VALID_CONTRACT,
        signature: 'function name() view returns (string)',
      });

      expect(result).toBe('USD Coin');
    });
  });

  // ── ABI + functionName path ───────────────────────────────────────

  describe('abi + functionName param', () => {
    it('should call publicClient.readContract directly with provided abi/functionName', async () => {
      const encoded = encodeFunctionResult({
        abi: erc20Abi,
        functionName: 'balanceOf',
        result: 5000000n,
      });
      const client = createReadClient(encoded);

      const result = await readContract(client, {
        address: VALID_CONTRACT,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [VALID_ACCOUNT],
      });

      expect(result).toBe(5000000n);
    });
  });

  // ── autoResolve path ──────────────────────────────────────────────

  describe('autoResolve', () => {
    it('should fetch ABI from resolveABI when autoResolve=true and no abi/signature', async () => {
      vi.mocked(resolveABI).mockResolvedValueOnce(erc20Abi);

      const encoded = encodeFunctionResult({
        abi: erc20Abi,
        functionName: 'balanceOf',
        result: 999n,
      });
      const client = createReadClient(encoded);

      const result = await readContract(client, {
        address: VALID_CONTRACT,
        functionName: 'balanceOf',
        args: [VALID_ACCOUNT],
        autoResolve: true,
      });

      expect(resolveABI).toHaveBeenCalled();
      expect(result).toBe(999n);
    });

    it('should throw when autoResolve returns null', async () => {
      vi.mocked(resolveABI).mockResolvedValueOnce(null);

      const client = createReadClient('0x');

      try {
        await readContract(client, {
          address: VALID_CONTRACT,
          functionName: 'balanceOf',
          autoResolve: true,
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_CALL_FAILED);
      }
    });
  });

  // ── Passes args ───────────────────────────────────────────────────

  describe('args passthrough', () => {
    it('should pass args to publicClient.readContract', async () => {
      let capturedArgs: unknown;
      const encoded = encodeFunctionResult({
        abi: erc20Abi,
        functionName: 'balanceOf',
        result: 42n,
      });

      const client = createMockGIWAClient({
        eth_call: (...args: unknown[]) => {
          capturedArgs = args;
          return encoded;
        },
      });

      await readContract(client, {
        address: VALID_CONTRACT,
        signature: 'balanceOf(address)',
        args: [VALID_ACCOUNT],
      });

      // eth_call was called with encoded calldata that includes the address arg
      expect(capturedArgs).toBeDefined();
    });
  });

  // ── Error paths ───────────────────────────────────────────────────

  describe('error handling', () => {
    it('should throw CONTRACT_INVALID_ADDRESS for invalid address', async () => {
      const client = createReadClient('0x');

      try {
        await readContract(client, {
          address: 'bad-addr' as `0x${string}`,
          signature: 'balanceOf(address)',
          args: [VALID_ACCOUNT],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_INVALID_ADDRESS);
      }
    });

    it('should throw CONTRACT_CALL_FAILED when no abi, signature, or autoResolve', async () => {
      const client = createReadClient('0x');

      try {
        await readContract(client, {
          address: VALID_CONTRACT,
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_CALL_FAILED);
      }
    });

    it('should wrap RPC error as CONTRACT_CALL_FAILED', async () => {
      const client = createMockGIWAClient({
        eth_call: () => {
          throw new Error('execution reverted');
        },
      });

      try {
        await readContract(client, {
          address: VALID_CONTRACT,
          signature: 'balanceOf(address)',
          args: [VALID_ACCOUNT],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_CALL_FAILED);
      }
    });

    it('should throw CONTRACT_CALL_FAILED when abi provided but no functionName', async () => {
      const client = createReadClient('0x');

      try {
        await readContract(client, {
          address: VALID_CONTRACT,
          abi: [{ type: 'function', name: 'balanceOf', inputs: [{ type: 'address', name: 'owner' }], outputs: [{ type: 'uint256' }], stateMutability: 'view' }],
          // no functionName — abi is present but functionName missing
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_CALL_FAILED);
        expect((error as GIWAError).message).toMatch(/functionName is required/);
      }
    });

    it('should throw CONTRACT_INVALID_SIGNATURE for event signature', async () => {
      const client = createReadClient('0x');

      try {
        await readContract(client, {
          address: VALID_CONTRACT,
          signature: 'event Transfer(address indexed from, address indexed to, uint256 value)',
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_INVALID_SIGNATURE);
        expect((error as GIWAError).message).toMatch(/Expected a function signature, got "event"/);
      }
    });

    it('should re-throw GIWAError without wrapping', async () => {
      const client = createReadClient('0x');

      try {
        await readContract(client, {
          address: 'invalid' as `0x${string}`,
          signature: 'balanceOf(address)',
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_INVALID_ADDRESS);
      }
    });

    it('should re-throw GIWAError thrown inside publicClient.readContract', async () => {
      const client = createReadClient('0x');
      const inner = new GIWAError({ code: GIWAErrorCode.CONTRACT_CALL_FAILED, message: 'inner error' });
      client.publicClient.readContract = async () => { throw inner; };

      try {
        await readContract(client, {
          address: VALID_CONTRACT,
          signature: 'balanceOf(address)',
          args: [VALID_ACCOUNT],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBe(inner);
      }
    });

    it('should use BaseError.shortMessage when wrapping viem BaseError', async () => {
      const client = createReadClient('0x');
      client.publicClient.readContract = async () => {
        throw new BaseError('Contract call reverted');
      };

      try {
        await readContract(client, {
          address: VALID_CONTRACT,
          signature: 'balanceOf(address)',
          args: [VALID_ACCOUNT],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_CALL_FAILED);
        expect((error as GIWAError).message).toMatch(/Contract call failed:/);
      }
    });

    it('should use generic message and undefined cause for non-Error thrown value', async () => {
      const client = createReadClient('0x');
      client.publicClient.readContract = async () => { throw 'string-error'; };

      try {
        await readContract(client, {
          address: VALID_CONTRACT,
          signature: 'balanceOf(address)',
          args: [VALID_ACCOUNT],
        });
        expect.fail('Expected GIWAError');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).message).toBe('Failed to read contract.');
        expect((error as GIWAError).cause).toBeUndefined();
      }
    });
  });
});
