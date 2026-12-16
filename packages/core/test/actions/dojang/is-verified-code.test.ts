import { describe, it, expect, vi, afterEach } from 'vitest';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';
import { isVerifiedCode } from '../../../src/actions/dojang/is-verified-code';
import { createMockReadClient } from '../../helpers/mock-transport';

const CODE_HASH = ('0x' + 'cc'.repeat(32)) as `0x${string}`;
const ATTESTER_ID = ('0x' + 'aa'.repeat(32)) as `0x${string}`;

afterEach(() => { vi.restoreAllMocks(); });

describe('isVerifiedCode', () => {
  it('should return true when code is verified', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(true);

    const result = await isVerifiedCode(client, {
      codeHash: CODE_HASH,
      domain: 'example.com',
      attesterId: ATTESTER_ID,
    });

    expect(result).toBe(true);
  });

  it('should return false when code is not verified', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(false);

    const result = await isVerifiedCode(client, {
      codeHash: CODE_HASH,
      domain: 'example.com',
      attesterId: ATTESTER_ID,
    });

    expect(result).toBe(false);
  });

  it('should canonicalize domain before calling readContract', async () => {
    const client = createMockReadClient();
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(true);

    await isVerifiedCode(client, {
      codeHash: CODE_HASH,
      domain: '  Example .COM  ',
      attesterId: ATTESTER_ID,
    });

    // canonicalizeDomain: trim, remove spaces, lowercase ASCII
    const callArgs = spy.mock.calls[0][0] as { args: unknown[] };
    expect(callArgs.args[1]).toBe('example.com');
  });

  it('should throw DOJANG_QUERY_FAILED on readContract error', async () => {
    const client = createMockReadClient();
    vi.spyOn(client.publicClient, 'readContract').mockRejectedValue(new Error('RPC failure'));

    try {
      await isVerifiedCode(client, {
        codeHash: CODE_HASH,
        domain: 'example.com',
        attesterId: ATTESTER_ID,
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
      await isVerifiedCode(client, {
        codeHash: CODE_HASH,
        domain: 'example.com',
        attesterId: ATTESTER_ID,
      });
      expect.fail('Expected GIWAError');
    } catch (error) {
      expect(error).toBeInstanceOf(GIWAError);
      expect((error as GIWAError).code).toBe(GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND);
    }
  });

  it('should pass codeHash, canonicalDomain, attesterId to readContract', async () => {
    const client = createMockReadClient();
    const spy = vi.spyOn(client.publicClient, 'readContract').mockResolvedValue(true);

    await isVerifiedCode(client, {
      codeHash: CODE_HASH,
      domain: 'example.com',
      attesterId: ATTESTER_ID,
    });

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      functionName: 'isVerifiedCode',
      args: [CODE_HASH, 'example.com', ATTESTER_ID],
    }));
  });
});
