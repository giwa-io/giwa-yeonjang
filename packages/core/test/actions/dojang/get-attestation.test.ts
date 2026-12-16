import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseError } from 'viem';
import type { Hex } from 'viem';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { getAttestation } from '../../../src/actions/dojang/get-attestation';
import { easAbi } from '../../../src/actions/dojang/abi';
import { PREDEPLOYS } from '../../../src/actions/dojang/constants';
import { createMockReadClient } from '../../helpers/mock-transport';

const UID = ('0x' + '12'.repeat(32)) as Hex;
const RECIPIENT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const ATTESTER = '0x09B170CA2A006081042992bCE7379B85a02149C6' as const;

const SAMPLE = {
  uid: UID,
  schema: ('0x' + 'ab'.repeat(32)) as Hex,
  time: 1700000000n,
  expirationTime: 0n,
  revocationTime: 0n,
  refUID: ('0x' + '00'.repeat(32)) as Hex,
  recipient: RECIPIENT,
  attester: ATTESTER,
  revocable: true,
  data: '0x' as Hex,
};

afterEach(() => { vi.restoreAllMocks(); });

describe('getAttestation', () => {
  it('should call EAS.getAttestation with the uid against the EAS predeploy', async () => {
    const client = createMockReadClient();
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(SAMPLE);

    await getAttestation(client, { uid: UID });

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      address: PREDEPLOYS.EAS,
      abi: easAbi,
      functionName: 'getAttestation',
      args: [UID],
    }));
  });

  it('should return the full attestation record', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(SAMPLE);

    const result = await getAttestation(client, { uid: UID });

    expect(result).toEqual(SAMPLE);
    expect(result.recipient).toBe(RECIPIENT);
    expect(result.revocationTime).toBe(0n);
  });

  it('should use provided easAddress override', async () => {
    const client = createMockReadClient();
    const customEAS = '0x1111111111111111111111111111111111111111' as const;
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(SAMPLE);

    await getAttestation(client, { uid: UID, easAddress: customEAS });

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ address: customEAS }));
  });

  it('should throw DOJANG_QUERY_FAILED when readContract rejects', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(new Error('RPC timeout'));

    await expect(getAttestation(client, { uid: UID }))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_QUERY_FAILED });
  });

  it('should include BaseError.shortMessage when viem BaseError is thrown', async () => {
    const client = createMockReadClient();
    const baseError = new BaseError('Execution reverted', { name: 'ContractFunctionExecutionError' });
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(baseError);

    try {
      await getAttestation(client, { uid: UID });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
      expect((error as GIWAError).message).toContain('Attestation read failed:');
      expect((error as GIWAError).cause).toBe(baseError);
    }
  });
});
