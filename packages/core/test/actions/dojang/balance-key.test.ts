import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeAbiParameters } from 'viem';
import { getBalanceAttestationKey, listAttestations, toCoinType, attestationIndexerAbi } from '@giwa-io/core';
import { createMockReadClient } from '../../helpers/mock-transport';

// Independent fixture: cast abi-encode 'f(uint256,uint64)' 123 1700000000 | cast keccak
const KEY = '0xefe9f0d40ada6b1def62499aaab208b46d2e7ce25badaefb042a4f32504de8da';
const UID = `0x${'11'.repeat(32)}` as const;
const SCHEMA = `0x${'22'.repeat(32)}` as const;
const ATTESTER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

describe('balance attestation index key', () => {
  it('matches an independently encoded Solidity ABI fixture', () => {
    expect(getBalanceAttestationKey(123n, 1700000000n)).toBe(KEY);
  });
  it('supports a ticker and its equivalent raw coinType', () => {
    expect(getBalanceAttestationKey('ETH', 1n)).toBe(getBalanceAttestationKey(toCoinType('ETH'), 1n));
  });
  it.each([[-1n, 0n], [1n << 256n, 0n], [0n, -1n], [0n, 1n << 64n]])('rejects invalid ranges %s, %s', (coin, time) => {
    expect(() => getBalanceAttestationKey(coin, time)).toThrow(expect.objectContaining({ code: 'DOJANG_INVALID_PARAMS' }));
  });
  it('accepts both integer upper bounds', () => {
    expect(getBalanceAttestationKey((1n << 256n) - 1n, (1n << 64n) - 1n)).toMatch(/^0x[0-9a-f]{64}$/);
  });
  it('retains the structured invalid ticker error', () => {
    expect(() => getBalanceAttestationKey('', 0n)).toThrow(expect.objectContaining({ code: 'DOJANG_INVALID_COIN_TYPE' }));
  });
  it('retrieves the keyed record through real viem ABI encoding; an omitted key is not a wildcard', async () => {
    const client = createMockReadClient({ eth_call: (...args) => {
      const call = args[0] as { data: `0x${string}` };
      const decoded = decodeFunctionData({ abi: attestationIndexerAbi, data: call.data });
      expect(decoded.functionName).toBe('getAttestationUids');
      const uids = decoded.args?.[2] === KEY ? [UID] : [];
      return encodeAbiParameters([{ type: 'bytes32[]' }], [uids]);
    } });
    const params = { schemaUid: SCHEMA, attester: ATTESTER } as const;
    expect(await listAttestations(client, params)).toEqual([]);
    expect(await listAttestations(client, { ...params, key: getBalanceAttestationKey(123n, 1700000000n) })).toEqual([UID]);
  });
});
