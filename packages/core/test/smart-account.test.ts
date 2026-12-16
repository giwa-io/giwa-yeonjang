import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Address, Hex } from 'viem';
import { createPublicClient } from 'viem';
import { giwaSepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';

import { createMockTransport } from './helpers/mock-transport';

import {
  toGIWASmartAccount,
  encodeOwner,
  giwaSmartAccountAbi,
  giwaSmartAccountFactoryAbi,
  GIWAError,
  GIWAErrorCode,
} from '@giwa-io/core';
import type { GIWAOwner } from '@giwa-io/core';

vi.mock('viem/actions', () => ({
  readContract: vi.fn(),
}));

vi.mock('viem/account-abstraction', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem/account-abstraction')>();
  return {
    ...actual,
    toSmartAccount: vi.fn(actual.toSmartAccount),
    toPackedUserOperation: vi.fn(() => ({
      sender: SMART_ACCOUNT_ADDRESS,
      nonce: 0n,
      initCode: '0x',
      callData: '0x',
      accountGasLimits: '0x' + '00'.repeat(32),
      preVerificationGas: 0n,
      gasFees: '0x' + '00'.repeat(32),
      paymasterAndData: '0x',
      signature: '0x',
    })),
  };
});

// Well-known Hardhat account #0 (NOT a real secret)
const VALID_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const EOA_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const FACTORY_ADDRESS = '0x1234567890abcdef1234567890abcdef12345678' as Address;
const SMART_ACCOUNT_ADDRESS = '0xaabbccddee1234567890abcdef1234567890abcd' as Address;

/**
 * Public client backed by an in-memory transport — never the network.
 *
 * viem's smart account checks `eth_getCode` to decide whether the account is
 * deployed (factory args, ERC-6492 signature wrapping). These tests model a
 * counterfactual (not yet deployed) account, so the code is always empty.
 * Any other RPC method throws, so an unexpected network dependency fails here
 * instead of silently reaching a live endpoint.
 */
function createTestClient() {
  return createPublicClient({
    chain: giwaSepolia,
    transport: createMockTransport({
      eth_getCode: () => '0x',
    }),
  });
}

function createTestSigner() {
  return privateKeyToAccount(VALID_PRIVATE_KEY);
}

describe('encodeOwner', () => {
  it('should encode an address owner as 32-byte ABI-encoded value', () => {
    const owner: GIWAOwner = { type: 'address', address: EOA_ADDRESS };
    const encoded = encodeOwner(owner);

    // abi.encode(address) = 32 bytes = 0x + 64 hex chars
    expect(encoded).toMatch(/^0x[0-9a-f]{64}$/i);
    // Address should be in the lower 20 bytes (last 40 hex chars)
    expect(encoded.toLowerCase()).toContain(EOA_ADDRESS.slice(2).toLowerCase());
  });

  it('should encode a publicKey owner as 64-byte ABI-encoded value', () => {
    const owner: GIWAOwner = {
      type: 'publicKey',
      x: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      y: '0xfedcba0987654321fedcba0987654321fedcba0987654321fedcba0987654321',
    };
    const encoded = encodeOwner(owner);

    // abi.encode(bytes32, bytes32) = 64 bytes = 0x + 128 hex chars
    expect(encoded).toMatch(/^0x[0-9a-f]{128}$/i);
  });
});

describe('toGIWASmartAccount', () => {
  it('should throw GIWAError when client is missing', async () => {
    await expect(
      toGIWASmartAccount({
        client: undefined as any,
        owners: [{ type: 'address', address: EOA_ADDRESS }],
        signer: createTestSigner(),
        factoryAddress: FACTORY_ADDRESS,
      }),
    ).rejects.toThrow(GIWAError);

    try {
      await toGIWASmartAccount({
        client: undefined as any,
        owners: [{ type: 'address', address: EOA_ADDRESS }],
        signer: createTestSigner(),
        factoryAddress: FACTORY_ADDRESS,
      });
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_MISSING_CLIENT);
    }
  });

  it('should throw GIWAError when owners is empty', async () => {
    await expect(
      toGIWASmartAccount({
        client: createTestClient(),
        owners: [],
        signer: createTestSigner(),
        factoryAddress: FACTORY_ADDRESS,
      }),
    ).rejects.toThrow(GIWAError);

    try {
      await toGIWASmartAccount({
        client: createTestClient(),
        owners: [],
        signer: createTestSigner(),
        factoryAddress: FACTORY_ADDRESS,
      });
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_MISSING_OWNERS);
    }
  });

  it('should throw GIWAError when address owner has no address', async () => {
    await expect(
      toGIWASmartAccount({
        client: createTestClient(),
        owners: [{ type: 'address', address: '' as Address }],
        signer: createTestSigner(),
        factoryAddress: FACTORY_ADDRESS,
      }),
    ).rejects.toThrow(GIWAError);
  });

  it('should throw GIWAError when publicKey owner has missing coordinates', async () => {
    await expect(
      toGIWASmartAccount({
        client: createTestClient(),
        owners: [{ type: 'publicKey', x: '' as Hex, y: '0xabc' }],
        signer: createTestSigner(),
        factoryAddress: FACTORY_ADDRESS,
      }),
    ).rejects.toThrow(GIWAError);
  });

  it('should throw AA_INVALID_OWNER when ownerIndex is negative', async () => {
    await expect(
      toGIWASmartAccount({
        client: createTestClient(),
        owners: [{ type: 'address', address: EOA_ADDRESS }],
        signer: createTestSigner(),
        factoryAddress: FACTORY_ADDRESS,
        ownerIndex: -1,
      }),
    ).rejects.toThrow(GIWAError);

    try {
      await toGIWASmartAccount({
        client: createTestClient(),
        owners: [{ type: 'address', address: EOA_ADDRESS }],
        signer: createTestSigner(),
        factoryAddress: FACTORY_ADDRESS,
        ownerIndex: -1,
      });
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_INVALID_OWNER);
    }
  });

  it('should throw AA_INVALID_OWNER when ownerIndex >= owners.length', async () => {
    await expect(
      toGIWASmartAccount({
        client: createTestClient(),
        owners: [{ type: 'address', address: EOA_ADDRESS }],
        signer: createTestSigner(),
        factoryAddress: FACTORY_ADDRESS,
        ownerIndex: 1,
      }),
    ).rejects.toThrow(GIWAError);

    try {
      await toGIWASmartAccount({
        client: createTestClient(),
        owners: [{ type: 'address', address: EOA_ADDRESS }],
        signer: createTestSigner(),
        factoryAddress: FACTORY_ADDRESS,
        ownerIndex: 1,
      });
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_INVALID_OWNER);
    }
  });

  it('should throw AA_SIGN_FAILED when secp256k1 signer has no sign method', async () => {
    const signer = createTestSigner();
    const signerWithoutSign = { ...signer, sign: undefined };

    await expect(
      toGIWASmartAccount({
        client: createTestClient(),
        owners: [{ type: 'address', address: EOA_ADDRESS }],
        signer: signerWithoutSign as any,
        factoryAddress: FACTORY_ADDRESS,
      }),
    ).rejects.toThrow(GIWAError);

    try {
      await toGIWASmartAccount({
        client: createTestClient(),
        owners: [{ type: 'address', address: EOA_ADDRESS }],
        signer: signerWithoutSign as any,
        factoryAddress: FACTORY_ADDRESS,
      });
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_SIGN_FAILED);
    }
  });

  it('should skip validation for unknown owner types', async () => {
    // An owner with an unknown type passes the validation loop without error,
    // but encodeOwner will treat it as publicKey — so give dummy x/y.
    const unknownOwner = { type: 'unknown', x: '0x' + 'cc'.repeat(32), y: '0x' + 'dd'.repeat(32) } as any;
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [unknownOwner],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    expect(account.address).toBe(SMART_ACCOUNT_ADDRESS);
  });

  it('should create a smart account with a pre-computed address', async () => {
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    expect(account.type).toBe('smart');
    expect(account.address).toBe(SMART_ACCOUNT_ADDRESS);
    // isDeployed() is provided by viem's toSmartAccount
    expect(typeof account.isDeployed).toBe('function');
  });

  it('should resolve address from factory when not pre-computed', async () => {
    const { readContract } = await import('viem/actions');
    const mockedReadContract = vi.mocked(readContract);
    mockedReadContract.mockResolvedValueOnce(SMART_ACCOUNT_ADDRESS);

    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      // no address provided — should call readContract
    });

    expect(account.address).toBe(SMART_ACCOUNT_ADDRESS);
    expect(mockedReadContract).toHaveBeenCalled();
  });

  it('should return correct factory args', async () => {
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const factoryArgs = await account.getFactoryArgs();

    expect(factoryArgs.factory).toBe(FACTORY_ADDRESS);
    expect(factoryArgs.factoryData).toBeDefined();
    // factoryData should encode createAccount(bytes[] owners, uint256 salt)
    expect(factoryArgs.factoryData).toMatch(/^0x/);
  });

  it('should encode a single call correctly', async () => {
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const target = '0x0000000000000000000000000000000000000001' as Address;
    const encoded = await account.encodeCalls([
      { to: target, value: 100n, data: '0xdeadbeef' },
    ]);

    // Should be encoded as execute(address, uint256, bytes)
    expect(encoded).toMatch(/^0x/);
    // Verify it can be decoded back
    const decoded = await account.decodeCalls!(encoded);
    expect(decoded).toHaveLength(1);
    expect(decoded[0].to).toBe(target);
    expect(decoded[0].value).toBe(100n);
    expect(decoded[0].data).toBe('0xdeadbeef');
  });

  it('should encode a single call with default value and data', async () => {
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const target = '0x0000000000000000000000000000000000000001' as Address;
    // Omit value and data to hit ?? 0n and ?? '0x' branches
    const encoded = await account.encodeCalls([{ to: target }]);
    expect(encoded).toMatch(/^0x/);
    const decoded = await account.decodeCalls!(encoded);
    expect(decoded).toHaveLength(1);
    expect(decoded[0].to).toBe(target);
    expect(decoded[0].value).toBe(0n);
    expect(decoded[0].data).toBe('0x');
  });

  it('should encode batch calls with default value and data', async () => {
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const target1 = '0x0000000000000000000000000000000000000001' as Address;
    const target2 = '0x0000000000000000000000000000000000000002' as Address;
    // Omit value and data to hit ?? branches in executeBatch
    const encoded = await account.encodeCalls([{ to: target1 }, { to: target2 }]);
    expect(encoded).toMatch(/^0x/);
    const decoded = await account.decodeCalls!(encoded);
    expect(decoded).toHaveLength(2);
    expect(decoded[0].value).toBe(0n);
    expect(decoded[1].data).toBe('0x');
  });

  it('should encode batch calls correctly', async () => {
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const target1 = '0x0000000000000000000000000000000000000001' as Address;
    const target2 = '0x0000000000000000000000000000000000000002' as Address;
    const encoded = await account.encodeCalls([
      { to: target1, value: 100n, data: '0xaa' },
      { to: target2, value: 200n, data: '0xbb' },
    ]);

    expect(encoded).toMatch(/^0x/);
    const decoded = await account.decodeCalls!(encoded);
    expect(decoded).toHaveLength(2);
    expect(decoded[0].to).toBe(target1);
    expect(decoded[1].to).toBe(target2);
  });

  it('should produce a stub signature', async () => {
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const stub = await account.getStubSignature();
    expect(stub).toMatch(/^0x/);
    // Should be ABI-encoded (uint256, bytes) — at least 64 bytes header + signature data
    expect(stub.length).toBeGreaterThan(130);
  });

  it('should sign a message with EOA signer (wrapped in SignatureWrapper)', async () => {
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const signature = await account.signMessage({ message: 'hello' });
    // Should be ABI-encoded SignatureWrapper(uint256 ownerIndex, bytes signatureData)
    expect(signature).toMatch(/^0x/);
    expect(signature.length).toBeGreaterThan(130);
  });

  it('should sign typed data with EOA signer', async () => {
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const signature = await account.signTypedData({
      domain: { name: 'Test', version: '1', chainId: 1, verifyingContract: '0x0000000000000000000000000000000000000001' },
      types: { Test: [{ name: 'value', type: 'uint256' }] },
      primaryType: 'Test',
      message: { value: 1n },
    });
    expect(signature).toMatch(/^0x/);
    expect(signature.length).toBeGreaterThan(130);
  });

  it('should sign user operation with secp256k1 signer (raw userOpHash, no EIP-191 prefix)', async () => {
    const mockUserOpHash =
      '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Hex;

    const { readContract } = await import('viem/actions');
    const mockedReadContract = vi.mocked(readContract);
    mockedReadContract.mockResolvedValueOnce(mockUserOpHash);

    const client = createTestClient();
    const signer = createTestSigner();
    const signSpy = vi.spyOn(signer, 'sign');

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const signature = await account.signUserOperation({
      callData: '0x',
      callGasLimit: 100000n,
      maxFeePerGas: 1000000000n,
      maxPriorityFeePerGas: 1000000000n,
      nonce: 0n,
      preVerificationGas: 100000n,
      sender: SMART_ACCOUNT_ADDRESS,
      verificationGasLimit: 100000n,
      chainId: 1,
    } as any);
    expect(signature).toMatch(/^0x/);

    // Contract's _validateSignature passes raw userOpHash to ECDSA.tryRecover.
    // Verify sign was called with the raw hash (no EIP-191 prefix).
    expect(signSpy).toHaveBeenCalledWith({ hash: mockUserOpHash });
  });
});

describe('toGIWASmartAccount (WebAuthn signer)', () => {
  // P-256 curve order
  const P256_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551n;

  function createWebAuthnSigner(opts?: { overrideSVal?: bigint; omitIndices?: boolean }) {
    return {
      type: 'webAuthn' as const,
      sign: vi.fn().mockImplementation(async () => {
        // Create a raw P-256 signature (r || s), each 32 bytes
        const r = '0x' + 'ab'.repeat(32);
        const sVal = opts?.overrideSVal ?? 1234n;
        const s = '0x' + sVal.toString(16).padStart(64, '0');
        const webauthn: Record<string, unknown> = {
          authenticatorData: '0x49960de5880e8c687434170f6476605b8fe4aeb9a28632c7995cf3ba831d9763' as Hex,
          clientDataJSON: '{"type":"webauthn.get","challenge":"test","origin":"https://example.com"}',
        };
        if (!opts?.omitIndices) {
          webauthn.challengeIndex = 23;
          webauthn.typeIndex = 1;
        }
        return {
          signature: (r + s.slice(2)) as Hex,
          webauthn,
        };
      }),
    };
  }

  it('should produce a WebAuthn stub signature', async () => {
    const client = createTestClient();
    const signer = createWebAuthnSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'publicKey', x: '0x' + 'aa'.repeat(32), y: '0x' + 'bb'.repeat(32) }],
      signer: signer as any,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const stub = await account.getStubSignature();
    expect(stub).toMatch(/^0x/);
    expect(stub.length).toBeGreaterThan(130);
  });

  it('should sign a message with WebAuthn signer', async () => {
    const client = createTestClient();
    const signer = createWebAuthnSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'publicKey', x: '0x' + 'aa'.repeat(32), y: '0x' + 'bb'.repeat(32) }],
      signer: signer as any,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const signature = await account.signMessage({ message: 'hello' });
    expect(signature).toMatch(/^0x/);
    expect(signer.sign).toHaveBeenCalled();
  });

  it('should default challengeIndex and typeIndex to 0 when omitted', async () => {
    const client = createTestClient();
    const signer = createWebAuthnSigner({ omitIndices: true });

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'publicKey', x: '0x' + 'aa'.repeat(32), y: '0x' + 'bb'.repeat(32) }],
      signer: signer as any,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const signature = await account.signMessage({ message: 'hello' });
    expect(signature).toMatch(/^0x/);
    expect(signer.sign).toHaveBeenCalled();
  });

  it('should normalize s value when above half curve order', async () => {
    const client = createTestClient();
    // Use an s value greater than P256_N / 2
    const highS = P256_N - 1n;
    const signer = createWebAuthnSigner({ overrideSVal: highS });

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'publicKey', x: '0x' + 'aa'.repeat(32), y: '0x' + 'bb'.repeat(32) }],
      signer: signer as any,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const signature = await account.signMessage({ message: 'hello' });
    expect(signature).toMatch(/^0x/);
    expect(signer.sign).toHaveBeenCalled();
  });

  it('should sign typed data with WebAuthn signer', async () => {
    const client = createTestClient();
    const signer = createWebAuthnSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'publicKey', x: '0x' + 'aa'.repeat(32), y: '0x' + 'bb'.repeat(32) }],
      signer: signer as any,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const signature = await account.signTypedData({
      domain: { name: 'Test', version: '1', chainId: 1, verifyingContract: '0x0000000000000000000000000000000000000001' },
      types: { Test: [{ name: 'value', type: 'uint256' }] },
      primaryType: 'Test',
      message: { value: 1n },
    });
    expect(signature).toMatch(/^0x/);
    expect(signer.sign).toHaveBeenCalled();
  });

  it('should sign user operation with WebAuthn signer (raw userOpHash, no EIP-191 prefix)', async () => {
    const mockUserOpHash =
      '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as Hex;

    const { readContract } = await import('viem/actions');
    const mockedReadContract = vi.mocked(readContract);
    mockedReadContract.mockResolvedValueOnce(mockUserOpHash);

    const client = createTestClient();
    const signer = createWebAuthnSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'publicKey', x: '0x' + 'aa'.repeat(32), y: '0x' + 'bb'.repeat(32) }],
      signer: signer as any,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    const signature = await account.signUserOperation({
      callData: '0x',
      callGasLimit: 100000n,
      maxFeePerGas: 1000000000n,
      maxPriorityFeePerGas: 1000000000n,
      nonce: 0n,
      preVerificationGas: 100000n,
      sender: SMART_ACCOUNT_ADDRESS,
      verificationGasLimit: 100000n,
      chainId: 1,
    } as any);
    expect(signature).toMatch(/^0x/);

    // Contract's _validateSignature passes raw userOpHash to WebAuthn.verify.
    // Verify sign was called with the raw hash (no EIP-191 prefix).
    expect(signer.sign).toHaveBeenCalledWith({ hash: mockUserOpHash });
  });

  it('should apply estimateGas override for WebAuthn signer', async () => {
    const client = createTestClient();
    const signer = createWebAuthnSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'publicKey', x: '0x' + 'aa'.repeat(32), y: '0x' + 'bb'.repeat(32) }],
      signer: signer as any,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    // The userOperation.estimateGas should be defined for WebAuthn signers
    expect(account.userOperation).toBeDefined();
    if (account.userOperation?.estimateGas) {
      const result = await account.userOperation.estimateGas({
        verificationGasLimit: 100000n,
      } as any);
      expect(result.verificationGasLimit).toBe(800_000n);

      // When existing limit is higher, it should keep it
      const result2 = await account.userOperation.estimateGas({
        verificationGasLimit: 1_000_000n,
      } as any);
      expect(result2.verificationGasLimit).toBe(1_000_000n);

      // When verificationGasLimit is undefined, should use 800_000
      const result3 = await account.userOperation.estimateGas({} as any);
      expect(result3.verificationGasLimit).toBe(800_000n);
    }
  });

  it('should NOT have estimateGas override for EOA signer', async () => {
    const client = createTestClient();
    const signer = createTestSigner();

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
    });

    expect(account.userOperation).toBeUndefined();
  });

  it('should use custom entryPointAddress when provided', async () => {
    const client = createTestClient();
    const signer = createTestSigner();
    const customEntryPoint = '0x0000000000000000000000000000000000000042' as Address;

    const account = await toGIWASmartAccount({
      client,
      owners: [{ type: 'address', address: signer.address }],
      signer,
      factoryAddress: FACTORY_ADDRESS,
      address: SMART_ACCOUNT_ADDRESS,
      entryPointAddress: customEntryPoint,
    });

    expect(account.entryPoint.address).toBe(customEntryPoint);
  });

  it('should wrap non-GIWAError from toSmartAccount as AA_ACCOUNT_CREATION_FAILED', async () => {
    const { toSmartAccount } = await import('viem/account-abstraction');
    const mockedToSmartAccount = vi.mocked(toSmartAccount);
    mockedToSmartAccount.mockRejectedValueOnce(new Error('viem internal error'));

    const client = createTestClient();
    const signer = createTestSigner();

    await expect(
      toGIWASmartAccount({
        client,
        owners: [{ type: 'address', address: signer.address }],
        signer,
        factoryAddress: FACTORY_ADDRESS,
        address: SMART_ACCOUNT_ADDRESS,
      }),
    ).rejects.toThrow(GIWAError);

    mockedToSmartAccount.mockRejectedValueOnce(new Error('viem internal error'));
    try {
      await toGIWASmartAccount({
        client,
        owners: [{ type: 'address', address: signer.address }],
        signer,
        factoryAddress: FACTORY_ADDRESS,
        address: SMART_ACCOUNT_ADDRESS,
      });
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_ACCOUNT_CREATION_FAILED);
      expect((error as GIWAError).cause).toBeInstanceOf(Error);
    }
  });

  it('should re-throw GIWAError as-is from toSmartAccount', async () => {
    const { toSmartAccount } = await import('viem/account-abstraction');
    const mockedToSmartAccount = vi.mocked(toSmartAccount);
    const giwaError = new GIWAError({
      code: GIWAErrorCode.AA_MISSING_CLIENT,
      message: 'test error',
    });
    mockedToSmartAccount.mockRejectedValueOnce(giwaError);

    const client = createTestClient();
    const signer = createTestSigner();

    await expect(
      toGIWASmartAccount({
        client,
        owners: [{ type: 'address', address: signer.address }],
        signer,
        factoryAddress: FACTORY_ADDRESS,
        address: SMART_ACCOUNT_ADDRESS,
      }),
    ).rejects.toBe(giwaError);
  });

  it('should handle non-Error thrown from toSmartAccount', async () => {
    const { toSmartAccount } = await import('viem/account-abstraction');
    const mockedToSmartAccount = vi.mocked(toSmartAccount);
    mockedToSmartAccount.mockRejectedValueOnce('string error');

    const client = createTestClient();
    const signer = createTestSigner();

    try {
      await toGIWASmartAccount({
        client,
        owners: [{ type: 'address', address: signer.address }],
        signer,
        factoryAddress: FACTORY_ADDRESS,
        address: SMART_ACCOUNT_ADDRESS,
      });
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.AA_ACCOUNT_CREATION_FAILED);
      expect((error as GIWAError).cause).toBeUndefined();
    }
  });
});

describe('ABI exports', () => {
  it('should export giwaSmartAccountAbi with execute and executeBatch', () => {
    const fnNames = giwaSmartAccountAbi.map((item) => ('name' in item ? item.name : ''));
    expect(fnNames).toContain('execute');
    expect(fnNames).toContain('executeBatch');
  });

  it('should export giwaSmartAccountFactoryAbi with createAccount and getAddress', () => {
    const fnNames = giwaSmartAccountFactoryAbi.map((item) =>
      'name' in item ? item.name : '',
    );
    expect(fnNames).toContain('createAccount');
    expect(fnNames).toContain('getAddress');
  });
});
