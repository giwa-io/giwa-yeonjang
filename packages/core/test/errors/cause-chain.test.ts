import { describe, it, expect } from 'vitest';

import { TimeoutError } from 'viem';

import { causeChain, walkCauses } from '../../src/errors/cause-chain';
import { submissionAnswerLost, submit } from '../../src/actions/submission';
import { GIWAErrorCode } from '../../src/errors/types';

/** Two errors that are each other's cause. */
function cyclic() {
  const a = new Error('a');
  const b = new Error('b', { cause: a });
  (a as { cause?: unknown }).cause = b;
  return a;
}

describe('causeChain', () => {
  it('lists an error and its causes, outermost first', () => {
    const inner = new Error('inner');
    const outer = new Error('outer', { cause: inner });
    expect(causeChain(outer)).toEqual([outer, inner]);
  });

  it('stops at a cycle', () => {
    const a = cyclic();
    expect(causeChain(a)).toEqual([a, a.cause]);
  });

  const wrappedIn = (depth: number, inner: Error) => {
    let e: Error = inner;
    for (let i = 0; i < depth; i++) e = new Error(`wrapper ${i}`, { cause: e });
    return e;
  };

  it('stops after the limit, and says it was cut short', () => {
    const deep = wrappedIn(1_500, new Error('inner'));
    expect(causeChain(deep)).toHaveLength(1_000);
    expect(walkCauses(deep).truncated).toBe(true);
    expect(walkCauses(wrappedIn(10, new Error('inner'))).truncated).toBe(false);
  });

  it('finds a lost submission far down a deep chain (past 32 links)', async () => {
    const lost = new TimeoutError({ body: { method: 'eth_sendRawTransaction', params: ['0x02'] }, url: 'http://rpc.test' });
    await expect(submit(() => Promise.reject(wrappedIn(40, lost)), 'transaction'))
      .rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it('treats a chain too deep to read to its end as unconfirmed', async () => {
    await expect(submit(() => Promise.reject(wrappedIn(1_500, new Error('inner'))), 'transaction'))
      .rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it('keeps the submission check from looping on a cyclic error', () => {
    expect(submissionAnswerLost(cyclic())).toBe(false);
  });
});
