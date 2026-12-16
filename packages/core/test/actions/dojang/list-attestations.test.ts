import { describe, it, expect, vi, afterEach } from 'vitest';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { listAttestations } from '../../../src/actions/dojang/list-attestations';
import { createMockReadClient } from '../../helpers/mock-transport';

const SCHEMA_UID = ('0x' + 'dd'.repeat(32)) as `0x${string}`;
const ATTESTER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const UID_1 = ('0x' + '11'.repeat(32)) as `0x${string}`;
const UID_2 = ('0x' + '22'.repeat(32)) as `0x${string}`;
const ZERO_KEY = ('0x' + '00'.repeat(32)) as `0x${string}`;
const CUSTOM_KEY = ('0x' + 'ff'.repeat(32)) as `0x${string}`;

afterEach(() => { vi.restoreAllMocks(); });

describe('listAttestations', () => {
  it('should return empty array when no attestations', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockResolvedValue([]);

    const result = await listAttestations(client, {
      schemaUid: SCHEMA_UID,
      attester: ATTESTER,
    });

    expect(result).toEqual([]);
  });

  it('should return array of Hex UIDs', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockResolvedValue([UID_1, UID_2]);

    const result = await listAttestations(client, {
      schemaUid: SCHEMA_UID,
      attester: ATTESTER,
    });

    expect(result).toEqual([UID_1, UID_2]);
  });

  it('should use provided key parameter when given', async () => {
    const client = createMockReadClient();
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue([]);

    await listAttestations(client, {
      schemaUid: SCHEMA_UID,
      attester: ATTESTER,
      key: CUSTOM_KEY,
    });

    const callArgs = spy.mock.calls[0][0] as { args: unknown[] };
    expect(callArgs.args[2]).toBe(CUSTOM_KEY);
  });

  it('should use zero bytes32 key when key omitted', async () => {
    const client = createMockReadClient();
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue([]);

    await listAttestations(client, {
      schemaUid: SCHEMA_UID,
      attester: ATTESTER,
    });

    const callArgs = spy.mock.calls[0][0] as { args: unknown[] };
    expect(callArgs.args[2]).toBe(ZERO_KEY);
  });

  it('should use attestationIndexerAbi and getAttestationUids functionName', async () => {
    const client = createMockReadClient();
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue([]);

    await listAttestations(client, {
      schemaUid: SCHEMA_UID,
      attester: ATTESTER,
    });

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      functionName: 'getAttestationUids',
      args: [SCHEMA_UID, ATTESTER, ZERO_KEY],
    }));
  });

  it('should throw DOJANG_QUERY_FAILED on readContract error', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(new Error('RPC failure'));

    try {
      await listAttestations(client, {
        schemaUid: SCHEMA_UID,
        attester: ATTESTER,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
    }
  });

  it('should throw DOJANG_ADDRESS_NOT_FOUND when no chain address', async () => {
    const client = createMockReadClient();
    (client as { chain: typeof client.chain }).chain = { id: 999999, name: 'unknown', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [] } } } as typeof client.chain;

    try {
      await listAttestations(client, {
        schemaUid: SCHEMA_UID,
        attester: ATTESTER,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND);
    }
  });
});
