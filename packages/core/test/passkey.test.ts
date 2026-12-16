import { describe, it, expect, vi } from 'vitest';
import type { Hex } from 'viem';

const mockCreateWebAuthnCredential = vi.fn();

vi.mock('viem/account-abstraction', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem/account-abstraction')>();
  return {
    ...actual,
    createWebAuthnCredential: (...args: unknown[]) => mockCreateWebAuthnCredential(...args),
  };
});

import {
  createPasskeyCredential,
  toPasskeyAccount,
  credentialToOwner,
  GIWAError,
  GIWAErrorCode,
} from '@giwa-io/core';

// A valid P256 public key (128 hex chars = 64 bytes: x || y)
const VALID_PUBLIC_KEY =
  'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4' as Hex;

const VALID_PUBLIC_KEY_WITH_PREFIX = `0x${VALID_PUBLIC_KEY}` as Hex;

const VALID_CREDENTIAL = {
  id: 'test-credential-id',
  publicKey: VALID_PUBLIC_KEY,
};

describe('credentialToOwner', () => {
  it('should convert a valid P256 public key to a GIWAOwner', () => {
    const owner = credentialToOwner({ publicKey: VALID_PUBLIC_KEY });

    expect(owner.type).toBe('publicKey');
    if (owner.type === 'publicKey') {
      // x = first 32 bytes = first 64 hex chars
      expect(owner.x).toBe(`0x${VALID_PUBLIC_KEY.slice(0, 64)}`);
      // y = last 32 bytes = last 64 hex chars
      expect(owner.y).toBe(`0x${VALID_PUBLIC_KEY.slice(64)}`);
    }
  });

  it('should handle public key with 0x prefix', () => {
    const owner = credentialToOwner({ publicKey: VALID_PUBLIC_KEY_WITH_PREFIX });

    expect(owner.type).toBe('publicKey');
    if (owner.type === 'publicKey') {
      expect(owner.x).toBe(`0x${VALID_PUBLIC_KEY.slice(0, 64)}`);
      expect(owner.y).toBe(`0x${VALID_PUBLIC_KEY.slice(64)}`);
    }
  });

  it('should throw GIWAError for empty public key', () => {
    expect(() => credentialToOwner({ publicKey: '' as Hex })).toThrow(GIWAError);

    try {
      credentialToOwner({ publicKey: '' as Hex });
    } catch (error) {
      expect((error as GIWAError).code).toBe(
        GIWAErrorCode.AA_PASSKEY_INVALID_CREDENTIAL,
      );
    }
  });

  it('should throw GIWAError for invalid length public key', () => {
    expect(() =>
      credentialToOwner({ publicKey: '0xabcd' as Hex }),
    ).toThrow(GIWAError);

    try {
      credentialToOwner({ publicKey: '0xabcd' as Hex });
    } catch (error) {
      expect((error as GIWAError).code).toBe(
        GIWAErrorCode.AA_PASSKEY_INVALID_CREDENTIAL,
      );
      expect((error as GIWAError).details).toHaveProperty('receivedLength');
    }
  });
});

describe('toPasskeyAccount', () => {
  it('should create a WebAuthn account from a valid credential', () => {
    const account = toPasskeyAccount({ credential: VALID_CREDENTIAL });

    expect(account.type).toBe('webAuthn');
    expect(account.id).toBe('test-credential-id');
    expect(account.publicKey).toBe(VALID_PUBLIC_KEY);
    expect(typeof account.sign).toBe('function');
    expect(typeof account.signMessage).toBe('function');
    expect(typeof account.signTypedData).toBe('function');
  });

  it('should throw GIWAError for missing credential', () => {
    expect(() =>
      toPasskeyAccount({ credential: undefined as any }),
    ).toThrow(GIWAError);

    try {
      toPasskeyAccount({ credential: undefined as any });
    } catch (error) {
      expect((error as GIWAError).code).toBe(
        GIWAErrorCode.AA_PASSKEY_INVALID_CREDENTIAL,
      );
    }
  });

  it('should throw GIWAError for credential with missing id', () => {
    expect(() =>
      toPasskeyAccount({
        credential: { id: '', publicKey: VALID_PUBLIC_KEY },
      }),
    ).toThrow(GIWAError);
  });

  it('should throw GIWAError for credential with missing publicKey', () => {
    expect(() =>
      toPasskeyAccount({
        credential: { id: 'test-id', publicKey: '' as Hex },
      }),
    ).toThrow(GIWAError);
  });
});

describe('createPasskeyCredential', () => {
  it('should throw GIWAError for empty name', async () => {
    await expect(
      createPasskeyCredential({ name: '' }),
    ).rejects.toThrow(GIWAError);

    try {
      await createPasskeyCredential({ name: '' });
    } catch (error) {
      expect((error as GIWAError).code).toBe(
        GIWAErrorCode.AA_PASSKEY_CREATION_FAILED,
      );
    }
  });

  it('should throw GIWAError when WebAuthn is not available', async () => {
    mockCreateWebAuthnCredential.mockRejectedValueOnce(new Error('WebAuthn not supported'));

    await expect(
      createPasskeyCredential({ name: 'Test Wallet' }),
    ).rejects.toThrow(GIWAError);

    mockCreateWebAuthnCredential.mockRejectedValueOnce(new Error('WebAuthn not supported'));

    try {
      await createPasskeyCredential({ name: 'Test Wallet' });
    } catch (error) {
      expect((error as GIWAError).code).toBe(
        GIWAErrorCode.AA_PASSKEY_CREATION_FAILED,
      );
      expect((error as GIWAError).cause).toBeInstanceOf(Error);
    }
  });

  it('should set cause to undefined when thrown value is not an Error', async () => {
    mockCreateWebAuthnCredential.mockRejectedValueOnce('string error');

    let caught: unknown;
    try {
      await createPasskeyCredential({ name: 'Test Wallet' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(GIWAError);
    expect((caught as GIWAError).code).toBe(GIWAErrorCode.AA_PASSKEY_CREATION_FAILED);
    expect((caught as GIWAError).cause).toBeUndefined();
  });
});

describe('Passkey + SmartAccount integration types', () => {
  it('credentialToOwner output should be compatible with GIWAOwner', () => {
    const owner = credentialToOwner({ publicKey: VALID_PUBLIC_KEY });

    // Should be a valid GIWAOwner that can be passed to toGIWASmartAccount
    expect(owner).toHaveProperty('type', 'publicKey');
    expect(owner).toHaveProperty('x');
    expect(owner).toHaveProperty('y');
  });

  it('toPasskeyAccount output should have webAuthn type for signer compatibility', () => {
    const account = toPasskeyAccount({ credential: VALID_CREDENTIAL });

    // Should be compatible with ToGIWASmartAccountParams.signer
    expect(account.type).toBe('webAuthn');
  });
});
