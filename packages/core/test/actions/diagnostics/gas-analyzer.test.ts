import { describe, it, expect, vi } from 'vitest';
import { encodeErrorResult, parseAbi, toFunctionSelector } from 'viem';

import { buildGasAnalysis, fetchOperatorFee } from '../../../src/actions/diagnostics/gas-analyzer';
import { BlockNotCanonicalError, BlockUnconfirmedError, blockStillCanonical } from '../../../src/actions/diagnostics/pinned-block';
import { mockBlockResponse } from '../../helpers/mock-transport';
import { createMockReadClient } from '../../helpers/mock-transport';
import type { TransactionInfo } from '../../../src/actions/transaction/types';

/* ------------------------------------------------------------------ */
/*  Helper to create minimal TransactionInfo for gas tests             */
/* ------------------------------------------------------------------ */

function makeTxInfo(overrides: Partial<TransactionInfo> = {}): TransactionInfo {
  return {
    hash: '0x' + 'aa'.repeat(32) as `0x${string}`,
    from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as `0x${string}`,
    to: '0x1234567890abcdef1234567890abcdef12345678' as `0x${string}`,
    nonce: 0,
    valueWei: 0n,
    valueEth: '0',
    status: 'success',
    blockNumber: 1n,
    blockHash: '0x' + 'bb'.repeat(32) as `0x${string}`,
    timestamp: 1700000000n,
    datetime: '2023-11-14T22:13:20.000Z',
    gasLimit: 100000n,
    gasUsed: 50000n,
    effectiveGasPrice: 1000000000n, // 1 gwei
    data: '0x',
    decodedCall: null,
    logs: null,
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/*  buildGasAnalysis                                                   */
/* ------------------------------------------------------------------ */

describe('buildGasAnalysis', () => {
  it('calculates gasUsagePercent correctly', () => {
    const txInfo = makeTxInfo({ gasLimit: 100000n, gasUsed: 21000n });
    const result = buildGasAnalysis(txInfo, {});

    expect(result.gasLimit).toBe(100000n);
    expect(result.gasUsed).toBe(21000n);
    expect(result.gasUsagePercent).toBe(21);
    expect(result.isOutOfGas).toBe(false);
  });

  it('detects out-of-gas when reverted and gasUsed === gasLimit', () => {
    const txInfo = makeTxInfo({ status: 'reverted', gasLimit: 100000n, gasUsed: 100000n });
    const result = buildGasAnalysis(txInfo, {});

    expect(result.gasUsagePercent).toBe(100);
    expect(result.isOutOfGas).toBe(true);
  });

  it('is NOT out-of-gas when success even if gasUsed is very high', () => {
    // Success TX using 99% of gas limit — normal, not out-of-gas
    const txInfo = makeTxInfo({ status: 'success', gasLimit: 100000n, gasUsed: 99000n });
    const result = buildGasAnalysis(txInfo, {});

    expect(result.gasUsagePercent).toBe(99);
    expect(result.isOutOfGas).toBe(false);
  });

  it('is NOT out-of-gas when reverted but gasUsed < gasLimit (normal revert)', () => {
    // Contract revert (require/revert), not out-of-gas
    const txInfo = makeTxInfo({ status: 'reverted', gasLimit: 100000n, gasUsed: 45000n });
    const result = buildGasAnalysis(txInfo, {});

    expect(result.isOutOfGas).toBe(false);
  });

  it('handles zero gasLimit (avoid division by zero)', () => {
    const txInfo = makeTxInfo({ gasLimit: 0n, gasUsed: 0n });
    const result = buildGasAnalysis(txInfo, {});

    expect(result.gasUsagePercent).toBe(0);
    expect(result.isOutOfGas).toBe(false);
  });

  it('extracts l1Fee from OP Stack receipt', () => {
    const txInfo = makeTxInfo({ gasLimit: 100000n, gasUsed: 50000n, effectiveGasPrice: 1000000000n });
    const receipt = { l1Fee: 500000000000n }; // 500 gwei

    const result = buildGasAnalysis(txInfo, receipt);

    expect(result.l1Fee).toBe(500000000000n);
  });

  it('sets l1Fee to null when not available', () => {
    const txInfo = makeTxInfo({ gasLimit: 100000n, gasUsed: 50000n, effectiveGasPrice: 1000000000n });
    const result = buildGasAnalysis(txInfo, {});

    expect(result.l1Fee).toBeNull();
  });

  it('calculates totalCostWei = l2Cost + l1Fee', () => {
    const txInfo = makeTxInfo({
      gasLimit: 100000n,
      gasUsed: 50000n,
      effectiveGasPrice: 1000000000n, // 1 gwei
    });
    const receipt = { l1Fee: 200000000000n }; // 200 gwei

    const result = buildGasAnalysis(txInfo, receipt);

    // l2Cost = 50000 * 1_000_000_000 = 50_000_000_000_000
    // totalCostWei = 50_000_000_000_000 + 200_000_000_000 = 50_200_000_000_000
    expect(result.totalCostWei).toBe(50_200_000_000_000n);
    expect(result.totalCostEth).toBe('0.0000502');
  });

  it('calculates totalCostWei without l1Fee', () => {
    const txInfo = makeTxInfo({
      gasLimit: 100000n,
      gasUsed: 50000n,
      effectiveGasPrice: 1000000000n,
    });

    const result = buildGasAnalysis(txInfo, {});

    // l2Cost = 50000 * 1_000_000_000 = 50_000_000_000_000
    expect(result.totalCostWei).toBe(50_000_000_000_000n);
  });

  it('handles null effectiveGasPrice', () => {
    const txInfo = makeTxInfo({
      gasLimit: 100000n,
      gasUsed: 50000n,
      effectiveGasPrice: null,
    });

    const result = buildGasAnalysis(txInfo, {});

    expect(result.effectiveGasPrice).toBeNull();
    expect(result.totalCostWei).toBe(0n);
  });

  it('handles null gasUsed (pending tx)', () => {
    const txInfo = makeTxInfo({
      gasLimit: 100000n,
      gasUsed: null,
    });

    const result = buildGasAnalysis(txInfo, {});

    expect(result.gasUsed).toBe(0n);
    expect(result.gasUsagePercent).toBe(0);
  });

  it('formats totalCostEth via formatEther', () => {
    const txInfo = makeTxInfo({
      gasLimit: 100000n,
      gasUsed: 21000n,
      effectiveGasPrice: 1000000000n, // 1 gwei
    });

    const result = buildGasAnalysis(txInfo, {});

    // 21000 * 1_000_000_000 = 21_000_000_000_000 wei = 0.000021 ETH
    expect(result.totalCostEth).toBe('0.000021');
  });

  it('calculates two-decimal gasUsagePercent', () => {
    // 33333 / 100000 = 33.33%
    const txInfo = makeTxInfo({ gasLimit: 100000n, gasUsed: 33333n });
    const result = buildGasAnalysis(txInfo, {});

    expect(result.gasUsagePercent).toBe(33.33);
  });
});

/* ------------------------------------------------------------------ */
/*  Operator fee (Isthmus / Jovian)                                    */
/* ------------------------------------------------------------------ */

describe('buildGasAnalysis — operator fee', () => {
  it('adds the operator fee to the total cost', () => {
    const result = buildGasAnalysis(makeTxInfo(), { l1Fee: 1000n }, 500n);
    // 50000 gas × 1 gwei + 1000 L1 fee + 500 operator fee
    expect(result.operatorFee).toBe(500n);
    expect(result.totalCostWei).toBe(50000n * 1000000000n + 1000n + 500n);
  });

  it('reports null and counts nothing when the operator fee is unknown', () => {
    const result = buildGasAnalysis(makeTxInfo(), { l1Fee: 1000n }, null);
    expect(result.operatorFee).toBeNull();
    expect(result.totalCostWei).toBe(50000n * 1000000000n + 1000n);
  });

  it('defaults the operator fee to unknown for existing callers', () => {
    expect(buildGasAnalysis(makeTxInfo(), null).operatorFee).toBeNull();
  });
});

describe('fetchOperatorFee', () => {
  const GPO = '0x420000000000000000000000000000000000000f';

  const BLOCK = ('0x' + 'bb'.repeat(32)) as `0x${string}`;
  const AT = { blockHash: BLOCK, blockNumber: 1n };

  it('reads getOperatorFee(gasUsed) from the GasPriceOracle at the given block, by hash', async () => {
    const calls: Array<{ to: string; data: string; block: unknown }> = [];
    const client = createMockReadClient({
      eth_call: (call, block) => {
        calls.push({ ...(call as { to: string; data: string }), block });
        return '0x' + (1234).toString(16).padStart(64, '0');
      },
    });

    await expect(fetchOperatorFee(client.publicClient, 21000n, AT)).resolves.toBe(1234n);
    expect(calls).toHaveLength(1);
    expect(calls[0].to.toLowerCase()).toBe(GPO);
    // getOperatorFee(uint256) selector + 21000 as the argument
    expect(calls[0].data.startsWith(toFunctionSelector('getOperatorFee(uint256)'))).toBe(true);
    expect(calls[0].data.endsWith((21000).toString(16).padStart(64, '0'))).toBe(true);
    // EIP-1898: pinned to that block, and refused if it is no longer canonical —
    // a replaced block at the same height could carry other fee settings.
    expect(calls[0].block).toEqual({ blockHash: BLOCK, requireCanonical: true });
  });

  it('is null without a block hash, rather than read at some height', async () => {
    const call = vi.fn();
    const client = createMockReadClient({ eth_call: call });
    await expect(fetchOperatorFee(client.publicClient, 21000n, { blockHash: null, blockNumber: null })).resolves.toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  it('returns null instead of throwing when the oracle cannot be read', async () => {
    const client = createMockReadClient({
      eth_call: () => { throw new Error('execution reverted'); },
    });
    await expect(fetchOperatorFee(client.publicClient, 21000n, AT)).resolves.toBeNull();
  });

  it('is null, without a height lookup, when the lookup is rate limited', async () => {
    const height = vi.fn(() => mockBlockResponse());
    const client = createMockReadClient({
      eth_call: () => { throw Object.assign(new Error('rate limit exceeded'), { code: -32005 }); },
      eth_getBlockByNumber: height,
    });
    await expect(fetchOperatorFee(client.publicClient, 21000n, AT)).resolves.toBeNull();
    expect(height).not.toHaveBeenCalled();
  });

  it("does not follow an OffchainLookup the RPC answers with (no CCIP Read to the URL it names)", async () => {
    // readContract would fetch the URL; the test-wide network guard would then fail this test.
    const offchainLookup = encodeErrorResult({
      abi: parseAbi(['error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)']),
      errorName: 'OffchainLookup',
      args: ['0x420000000000000000000000000000000000000F', ['https://ccip.example.com/{sender}/{data}'], '0x', '0x12345678', '0x'],
    });
    const client = createMockReadClient({
      eth_call: () => { throw Object.assign(new Error('execution reverted'), { code: 3, data: offchainLookup }); },
    });
    await expect(fetchOperatorFee(client.publicClient, 21000n, AT)).resolves.toBeNull();
  });

  it('throws BlockNotCanonicalError, not an unknown fee, when the node says the block is not canonical', async () => {
    const client = createMockReadClient({
      eth_call: () => { throw Object.assign(new Error('hash is not currently canonical'), { code: -32000 }); },
    });
    await expect(fetchOperatorFee(client.publicClient, 21000n, AT)).rejects.toBeInstanceOf(BlockNotCanonicalError);
  });

  it('throws BlockNotCanonicalError when the block is not found and another block is at its height', async () => {
    const client = createMockReadClient({
      eth_call: () => { throw Object.assign(new Error('block not found: canonical hash ' + BLOCK), { code: -32001 }); },
      eth_getBlockByNumber: () => mockBlockResponse('0x' + 'cc'.repeat(32)),
    });
    await expect(fetchOperatorFee(client.publicClient, 21000n, AT)).rejects.toBeInstanceOf(BlockNotCanonicalError);
  });

  it('throws BlockUnconfirmedError when the block is not found, nor any block at its height', async () => {
    const client = createMockReadClient({
      eth_call: () => { throw Object.assign(new Error('block not found: canonical hash ' + BLOCK), { code: -32001 }); },
      eth_getBlockByNumber: () => null,
    });
    await expect(fetchOperatorFee(client.publicClient, 21000n, AT)).rejects.toBeInstanceOf(BlockUnconfirmedError);
  });

  it('does not loop on an error whose causes form a cycle', async () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    (a as { cause?: unknown }).cause = b;
    const client = createMockReadClient();
    await expect(blockStillCanonical(client.publicClient, a, { hash: BLOCK, number: 1n })).resolves.toBe(false);
  });

  it('is null when the block is not found but still the one at its height', async () => {
    const client = createMockReadClient({
      eth_call: () => { throw Object.assign(new Error('block not found: canonical hash ' + BLOCK), { code: -32001 }); },
      eth_getBlockByNumber: () => mockBlockResponse(BLOCK),
    });
    await expect(fetchOperatorFee(client.publicClient, 21000n, AT)).resolves.toBeNull();
  });
});
