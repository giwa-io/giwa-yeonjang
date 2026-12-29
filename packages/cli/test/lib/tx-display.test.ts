import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeFunctionData, parseAbi } from 'viem';
import type { Hash } from 'viem';

import { getTransaction } from '@giwa-io/core';
import { createMockGIWAClient } from '../../../core/test/helpers/mock-transport';
import { printTransactionInfo } from '../../src/lib/tx-display';

const TX_HASH = `0x${'aa'.repeat(32)}` as Hash;
const TX_FROM = '0x3333333333333333333333333333333333333333';
const TX_TO = '0x4444444444444444444444444444444444444444';
const SENDER = '0x1111111111111111111111111111111111111111';
const BENEFICIARY = '0x2222222222222222222222222222222222222222';
const CALL_DATA = '0xdeadbeefcafebabe';
const ZERO_WORD = `0x${'00'.repeat(32)}` as const;
const SIGNATURE = 'handleOps((address,uint256,bytes,bytes,bytes32,uint256,bytes32,bytes,bytes)[],address)';
const NAMED_ABI = parseAbi([
  'function handleOps((address sender, uint256 nonce, bytes initCode, bytes callData, bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees, bytes paymasterAndData, bytes signature)[] ops, address beneficiary)',
]);
const INPUT = encodeFunctionData({
  abi: NAMED_ABI,
  functionName: 'handleOps',
  args: [[{
    sender: SENDER,
    nonce: 7n,
    initCode: '0x',
    callData: CALL_DATA,
    accountGasLimits: ZERO_WORD,
    preVerificationGas: 21000n,
    gasFees: ZERO_WORD,
    paymasterAndData: '0x',
    signature: '0xabcd',
  }], BENEFICIARY],
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('handleOps ABI resolution and display', () => {
  it.each([true, false])('preserves decoded values with verified ABI = %s', async (verified) => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      is_verified: verified,
      abi: verified ? NAMED_ABI : null,
    })));
    if (!verified) {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
        results: [{ id: 1, text_signature: SIGNATURE }],
      })));
    }
    vi.stubGlobal('fetch', fetchMock);
    // Read a pending transaction through the real SDK and viem decoder. All RPC
    // and explorer responses are in memory; no wallet or live network is used.
    const client = createMockGIWAClient({
      eth_getTransactionByHash: () => ({
        hash: TX_HASH, from: TX_FROM, to: TX_TO,
        blockHash: null, blockNumber: null, transactionIndex: null,
        value: '0x0', gas: '0x5208', gasPrice: '0x1',
        input: INPUT, nonce: '0x0', type: '0x0',
        v: '0x1b', r: ZERO_WORD, s: ZERO_WORD,
      }),
      eth_getTransactionReceipt: () => null,
    });
    const info = await getTransaction(client, { hash: TX_HASH, autoResolve: true });
    expect(info.decodedCall?.functionName).toBe('handleOps');
    expect(info.decodedCall?.selector).toBe('0x765e827f');
    expect(info.status).toBe('pending');

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    printTransactionInfo(info);
    const output = spy.mock.calls.map(([line]) => line).join('\n');
    expect(output).toContain(SENDER);
    expect(output).toContain(BENEFICIARY);
    expect(output).toContain(CALL_DATA);
    expect(output).not.toMatch(/sender:\s+\?/);
    expect(fetchMock).toHaveBeenCalledTimes(verified ? 1 : 2);
    if (verified) {
      expect(output).toContain('UserOp [0]');
      expect(output).toMatch(/nonce:\s+7/);
    } else {
      expect(Array.isArray((info.decodedCall!.args[0] as unknown[])[0])).toBe(true);
      expect(output).toContain('arg0:');
      expect(output).toContain('arg1:');
      expect(output).toMatch(/\n\s+7,/);
      expect(output).not.toContain('UserOp [');
    }
  });
});
