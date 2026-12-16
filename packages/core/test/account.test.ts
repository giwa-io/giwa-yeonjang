import { describe, it, expect } from 'vitest';

import { createLocalAccount, GIWAError, GIWAErrorCode } from '@giwa-io/core';

// Well-known Hardhat account #0 (NOT a real secret)
const VALID_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const EXPECTED_ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

describe('createLocalAccount', () => {
  it('should create an account from a valid private key', () => {
    const account = createLocalAccount({ privateKey: VALID_PRIVATE_KEY });

    expect(account.address).toBe(EXPECTED_ADDRESS);
    expect(account.type).toBe('local');
    expect(account.source).toBe('privateKey');
  });

  it('should accept a private key without 0x prefix', () => {
    const keyWithoutPrefix = VALID_PRIVATE_KEY.slice(2) as `0x${string}`;
    const account = createLocalAccount({ privateKey: keyWithoutPrefix });

    expect(account.address).toBe(EXPECTED_ADDRESS);
  });

  it('should throw GIWAError for empty private key', () => {
    expect(() => createLocalAccount({ privateKey: '' as `0x${string}` })).toThrow(GIWAError);

    try {
      createLocalAccount({ privateKey: '' as `0x${string}` });
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.ACCOUNT_INVALID_PRIVATE_KEY);
    }
  });

  it('should throw GIWAError for too-short private key', () => {
    expect(() => createLocalAccount({ privateKey: '0xdead' })).toThrow(GIWAError);

    try {
      createLocalAccount({ privateKey: '0xdead' });
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.ACCOUNT_INVALID_PRIVATE_KEY);
      expect((error as GIWAError).details).toHaveProperty('receivedLength');
    }
  });

  it('should throw GIWAError for non-hex private key', () => {
    const badKey = '0x' + 'zz'.repeat(32);
    expect(() => createLocalAccount({ privateKey: badKey as `0x${string}` })).toThrow(GIWAError);
  });

  it('should throw GIWAError for too-long private key', () => {
    const longKey = '0x' + 'aa'.repeat(33);
    expect(() => createLocalAccount({ privateKey: longKey as `0x${string}` })).toThrow(GIWAError);

    try {
      createLocalAccount({ privateKey: longKey as `0x${string}` });
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.ACCOUNT_INVALID_PRIVATE_KEY);
    }
  });
});
