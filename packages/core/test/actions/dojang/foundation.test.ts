import { describe, it, expect } from 'vitest';
import { keccak256, toHex } from 'viem';
import { giwaSepolia } from 'viem/chains';

/**
 * Dojang foundations: ABI, types, constants, resources, error codes.
 */

describe('dojang/constants', () => {
  it('DOJANG_ATTESTER_IDS.UPBIT_KOREA is keccak256(toHex("dojang.dojangattesterids.upbitkorea"))', async () => {
    const { DOJANG_ATTESTER_IDS } = await import(
      '../../../src/actions/dojang/constants'
    );
    const expected = keccak256(toHex('dojang.dojangattesterids.upbitkorea'));
    expect(DOJANG_ATTESTER_IDS.UPBIT_KOREA).toBe(expected);
  });

  it('PREDEPLOYS.EAS equals 0x4200000000000000000000000000000000000021', async () => {
    const { PREDEPLOYS } = await import(
      '../../../src/actions/dojang/constants'
    );
    expect(PREDEPLOYS.EAS).toBe('0x4200000000000000000000000000000000000021');
  });

  it('DOJANG_SCHEMA_IDS has 4 entries (ADDRESS, BALANCE, BALANCE_ROOT, VERIFY_CODE)', async () => {
    const { DOJANG_SCHEMA_IDS } = await import(
      '../../../src/actions/dojang/constants'
    );
    expect(Object.keys(DOJANG_SCHEMA_IDS)).toHaveLength(4);
    expect(DOJANG_SCHEMA_IDS).toHaveProperty('ADDRESS_DOJANG');
    expect(DOJANG_SCHEMA_IDS).toHaveProperty('BALANCE_DOJANG');
    expect(DOJANG_SCHEMA_IDS).toHaveProperty('BALANCE_ROOT_DOJANG');
    expect(DOJANG_SCHEMA_IDS).toHaveProperty('VERIFY_CODE_DOJANG');
  });

  it('DOJANG_SCHEMA_IDS values are bytes32 hex strings', async () => {
    const { DOJANG_SCHEMA_IDS } = await import(
      '../../../src/actions/dojang/constants'
    );
    for (const value of Object.values(DOJANG_SCHEMA_IDS)) {
      expect(value).toMatch(/^0x[0-9a-f]{64}$/);
    }
  });

  // Values published on docs.giwa.io (giwa-ecosystem/dojang/contracts).
  it('DOJANG_ATTESTER_IDS.TESTNET_FAUCET matches the published ID', async () => {
    const { DOJANG_ATTESTER_IDS } = await import(
      '../../../src/actions/dojang/constants'
    );
    expect(DOJANG_ATTESTER_IDS.TESTNET_FAUCET).toBe(
      '0xaa92f8c143657dde575de430aecaea6ca91f2e6072339b16932d426895d8d678',
    );
  });

  it('KNOWN_ATTESTERS contains UPBIT_KOREA and TESTNET_FAUCET addresses', async () => {
    const { KNOWN_ATTESTERS } = await import(
      '../../../src/actions/dojang/constants'
    );
    expect(KNOWN_ATTESTERS.UPBIT_KOREA).toBe(
      '0x09B170CA2A006081042992bCE7379B85a02149C6',
    );
    expect(KNOWN_ATTESTERS.TESTNET_FAUCET).toBe(
      '0x63CCe2b569A7bC35895ee24306c1512fefc06121',
    );
  });
});

describe('errors/types DOJANG codes', () => {
  it('GIWAErrorCode has all 6 DOJANG error codes', async () => {
    const { GIWAErrorCode } = await import('../../../src/errors/types');
    expect(GIWAErrorCode.DOJANG_QUERY_FAILED).toBe('DOJANG_QUERY_FAILED');
    expect(GIWAErrorCode.DOJANG_NOT_VERIFIED).toBe('DOJANG_NOT_VERIFIED');
    expect(GIWAErrorCode.DOJANG_ATTEST_FAILED).toBe('DOJANG_ATTEST_FAILED');
    expect(GIWAErrorCode.DOJANG_INVALID_COIN_TYPE).toBe(
      'DOJANG_INVALID_COIN_TYPE',
    );
    expect(GIWAErrorCode.DOJANG_INVALID_PARAMS).toBe('DOJANG_INVALID_PARAMS');
    expect(GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND).toBe(
      'DOJANG_ADDRESS_NOT_FOUND',
    );
  });
});

describe('resources/dojang', () => {
  it('getDojangAddresses(giwaSepolia) returns all 4 contract addresses', async () => {
    const { getDojangAddresses } = await import(
      '../../../src/resources/dojang'
    );
    const addrs = getDojangAddresses(giwaSepolia);
    expect(addrs).toBeDefined();
    expect(addrs!.dojangScroll).toBe(
      '0xd5077b67dcb56caC8b270C7788FC3E6ee03F17B9',
    );
    expect(addrs!.attestationIndexer).toBe(
      '0x9C9Bf29880448aB39795a11b669e22A0f1d790ec',
    );
    expect(addrs!.schemaBook).toBe(
      '0x78cBb3413FBb6aF05EF1D21e646440e56baE3AD6',
    );
    expect(addrs!.dojangAttesterBook).toBe(
      '0xDA282E89244424E297Ce8e78089B54D043FB28B6',
    );
    expect(addrs!.resolvers).toEqual({
      address: '0x692009FE206C3F897867F6BF7B5B45506B747F9e',
      balance: '0x6FFa7ABc1E380Bb967C78D5E648EF804e1fE6dAd',
      balanceRoot: '0xD90a964aB65bc02397De1E7fcBd230803bC1bEd0',
      verifyCode: '0x843fF433f7657901118fF3E2Eca915abb9BC12Df',
    });
  });

  it('dojangScrollAbi decodes MismatchRootAttester (added locally — DojangScroll 0.5.1)', async () => {
    const { dojangScrollAbi } = await import('../../../src/actions/dojang/abi');
    const names = dojangScrollAbi.filter((x) => x.type === 'error').map((x) => x.name);
    expect(names).toContain('MismatchRootAttester');
  });

  it('the published dojang-contracts still lacks each locally added error — drop a local copy when it ships', async () => {
    const { dojangScrollAbi: published } = await import('@giwa-io/dojang-contracts');
    const { DOJANG_SCROLL_EXTRA_ERRORS } = await import('../../../src/actions/dojang/abi');
    const names = published.filter((x) => x.type === 'error').map((x) => (x as { name: string }).name);
    for (const { name } of DOJANG_SCROLL_EXTRA_ERRORS) expect(names).not.toContain(name);
  });

  it('getDojangAddresses returns undefined for unknown chain', async () => {
    const { getDojangAddresses } = await import(
      '../../../src/resources/dojang'
    );
    const unknown = { id: 99999, name: 'unknown' } as any;
    expect(getDojangAddresses(unknown)).toBeUndefined();
  });
});

describe('dojang/abi', () => {
  it('exports dojangScrollAbi with expected function names', async () => {
    const { dojangScrollAbi } = await import(
      '../../../src/actions/dojang/abi'
    );
    const names = dojangScrollAbi.map((e: any) => e.name);
    expect(names).toContain('isVerified');
    expect(names).toContain('getVerifiedAddressAttestationUid');
    expect(names).toContain('getVerifiedBalance');
    expect(names).toContain('getVerifiedBalanceAttestationUid');
    expect(names).toContain('isVerifiedCode');
    expect(names).toContain('getVerifyCodeAttestationUid');
  });

  it('exports attestationIndexerAbi with overloaded getAttestationUid', async () => {
    const { attestationIndexerAbi } = await import(
      '../../../src/actions/dojang/abi'
    );
    const getUidFns = attestationIndexerAbi.filter(
      (e: any) => e.name === 'getAttestationUid',
    );
    expect(getUidFns).toHaveLength(2); // 3-arg and 4-arg overloads
  });

  it('exports easAbi with attest and getAttestation', async () => {
    const { easAbi } = await import('../../../src/actions/dojang/abi');
    const names = easAbi.map((e: any) => e.name);
    expect(names).toContain('attest');
    expect(names).toContain('getAttestation');
  });

  it('exports schemaBookAbi with getSchemaUid', async () => {
    const { schemaBookAbi } = await import('../../../src/actions/dojang/abi');
    const names = schemaBookAbi.map((e: any) => e.name);
    expect(names).toContain('getSchemaUid');
  });

  it('exports dojangAttesterBookAbi with getAttester', async () => {
    const { dojangAttesterBookAbi } = await import(
      '../../../src/actions/dojang/abi'
    );
    const names = dojangAttesterBookAbi.map((e: any) => e.name);
    expect(names).toContain('getAttester');
  });
});
