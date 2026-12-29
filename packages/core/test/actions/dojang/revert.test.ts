import { describe, it, expect } from 'vitest';
import { BaseError, ContractFunctionRevertedError, encodeErrorResult } from 'viem';
import type { Abi } from 'viem';

import { describeDojangRevert } from '../../../src/actions/dojang/revert';
import { dojangScrollAbi } from '../../../src/actions/dojang/abi';

const ADDR = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

/** The error viem builds when a call reverts with `data`. */
function reverted(abi: Abi, data: `0x${string}`) {
  return new ContractFunctionRevertedError({ abi, data, functionName: 'getVerifiedBalance' });
}

describe('describeDojangRevert', () => {
  it('falls back to the original query error when provider causes form a cycle', () => {
    const provider = new Error('provider unavailable');
    const query = new BaseError('query failed', { cause: provider });
    provider.cause = query;
    expect(describeDojangRevert(query)).toBeNull();
  });

  it('explains NotVerifiedAddress', () => {
    const data = encodeErrorResult({ abi: dojangScrollAbi, errorName: 'NotVerifiedAddress', args: [ADDR] });
    expect(describeDojangRevert(reverted(dojangScrollAbi, data))).toBe(`${ADDR} has no verified-address Dojang.`);
  });

  it('finds the revert when it is wrapped in another viem error', () => {
    const data = encodeErrorResult({ abi: dojangScrollAbi, errorName: 'NotVerifiedAddress', args: [ADDR] });
    const wrapped = new BaseError('call failed', { cause: reverted(dojangScrollAbi, data) });
    expect(describeDojangRevert(wrapped)).toContain('has no verified-address Dojang');
  });

  it('returns null for a decoded error that is not a DojangScroll error', () => {
    const abi = [{ type: 'error', name: 'Unrelated', inputs: [] }] as const;
    const data = encodeErrorResult({ abi, errorName: 'Unrelated' });
    expect(describeDojangRevert(reverted(abi, data))).toBeNull();
  });

  it('returns null when the revert carries no decodable data', () => {
    expect(describeDojangRevert(reverted(dojangScrollAbi, '0x'))).toBeNull();
  });

  it('returns null for a viem error that is not a revert', () => {
    expect(describeDojangRevert(new BaseError('HTTP request failed'))).toBeNull();
  });

  it('returns null for non-viem errors', () => {
    expect(describeDojangRevert(new Error('boom'))).toBeNull();
    expect(describeDojangRevert('boom')).toBeNull();
  });
});
