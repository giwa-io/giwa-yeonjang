import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Hash } from 'viem';

vi.mock('@giwa-io/core', () => ({ getReceiptInclusion: vi.fn() }));

import { getReceiptInclusion } from '@giwa-io/core';
import { INCLUSION_LOOKUP_MS, reportInclusion } from '../../src/lib/inclusion';

const client = { publicClient: {} as never };
const receipt = { blockHash: ('0x' + 'bb'.repeat(32)) as Hash };

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(getReceiptInclusion).mockReset();
});

describe('reportInclusion', () => {
  it('passes the lookup result through', async () => {
    vi.mocked(getReceiptInclusion).mockResolvedValue('sealed');
    await expect(reportInclusion(client, receipt)).resolves.toBe('sealed');
  });

  it("is 'unknown' when the lookup fails", async () => {
    vi.mocked(getReceiptInclusion).mockRejectedValue(new Error('over rate limit'));
    await expect(reportInclusion(client, receipt)).resolves.toBe('unknown');
  });

  it("is 'unknown' once the budget runs out, so a slow RPC does not hold back the hash", async () => {
    vi.useFakeTimers();
    vi.mocked(getReceiptInclusion).mockReturnValue(new Promise(() => {}));
    const run = reportInclusion(client, receipt);
    await vi.advanceTimersByTimeAsync(INCLUSION_LOOKUP_MS);
    await expect(run).resolves.toBe('unknown');
    // The lookup itself is cancelled, not just abandoned.
    const [, , options] = vi.mocked(getReceiptInclusion).mock.calls[0] as unknown as [unknown, unknown, { signal: AbortSignal }];
    expect(options.signal.aborted).toBe(true);
  });
});
