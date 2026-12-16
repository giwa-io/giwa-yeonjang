import { describe, it, expect } from 'vitest';
import { createPublicClient, encodeAbiParameters, encodeEventTopics, formatTransactionReceipt, parseAbi } from 'viem';
import type { Hash, Hex, TransactionReceipt } from 'viem';
import { giwaSepolia } from 'viem/chains';

import { GIWAErrorCode } from '@giwa-io/core';
import { settleUserOperation } from '../../src/actions/transaction/user-operation';
import { createMockTransport, mockBlockResponse } from '../helpers/mock-transport';

const USER_OP = ('0x' + 'dd'.repeat(32)) as Hash;
const BUNDLE = ('0x' + 'ee'.repeat(32)) as Hash;
const SEALED = ('0x' + 'bb'.repeat(32)) as Hash;
const PROVISIONAL = ('0x' + 'cd'.repeat(32)) as Hash;
const ENTRY_POINT = '0x433709009B8330FDa32311DF1C2AFA402eD8D009';
const OTHER = '0x' + '77'.repeat(20);

const eventAbi = parseAbi([
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
]);

function userOpLog(success: boolean, address = ENTRY_POINT) {
  return {
    address,
    topics: encodeEventTopics({
      abi: eventAbi,
      eventName: 'UserOperationEvent',
      args: { userOpHash: USER_OP, sender: '0x' + '11'.repeat(20) as Hex, paymaster: '0x' + '00'.repeat(20) as Hex },
    }),
    data: encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }],
      [0n, success, 1n, 1n],
    ),
    blockHash: SEALED, blockNumber: '0x1', logIndex: '0x0', transactionHash: BUNDLE, transactionIndex: '0x0', removed: false,
  };
}

function sealedBundle(logs: unknown[]) {
  return {
    transactionHash: BUNDLE, blockHash: SEALED, blockNumber: '0x1', from: '0x' + '22'.repeat(20), to: ENTRY_POINT,
    status: '0x1', gasUsed: '0x5208', cumulativeGasUsed: '0x5208', effectiveGasPrice: '0x1', contractAddress: null,
    logs, logsBloom: '0x' + '00'.repeat(256), transactionIndex: '0x0', type: '0x2',
  };
}

/** The bundler's answer: a failure, from a preconfirmed bundle. */
const preconfirmedFailure = {
  receipt: { transactionHash: BUNDLE, blockHash: PROVISIONAL, status: 'success', to: ENTRY_POINT, logs: [] } as unknown as TransactionReceipt,
  success: false,
};

function chain(handlers: Record<string, (...args: unknown[]) => unknown>) {
  return createPublicClient({
    chain: giwaSepolia,
    transport: createMockTransport({
      eth_getBlockByHash: (hash) => (hash === SEALED ? mockBlockResponse(SEALED) : null),
      ...handlers,
    }),
  });
}

describe('settleUserOperation', () => {
  it('returns a success as it is, without a lookup', async () => {
    const result = { ...preconfirmedFailure, success: true };
    await expect(settleUserOperation(chain({}), USER_OP, result)).resolves.toBe(result);
  });

  it("does not take the bundler's failure on a block hash alone", async () => {
    // The bundler names a block that exists — but the chain RPC has the bundle in
    // another block, where the operation succeeded. A resolvable hash is not proof
    // that the bundle is in that block.
    const OTHER_BLOCK = ('0x' + 'b0'.repeat(32)) as Hash;
    const result = { ...preconfirmedFailure, receipt: { ...preconfirmedFailure.receipt, blockHash: SEALED } };
    const client = chain({
      eth_getBlockByHash: (hash) => (hash === SEALED || hash === OTHER_BLOCK ? mockBlockResponse(hash as Hash) : null),
      eth_getTransactionReceipt: () => ({ ...sealedBundle([userOpLog(true)]), blockHash: OTHER_BLOCK }),
    });
    await expect(settleUserOperation(client, USER_OP, result)).resolves.toMatchObject({ success: true });
  });

  it('turns a preconfirmed failure into a success when the sealed bundle says so', async () => {
    // Reporting the preconfirmation's failure would make a caller that retries pay twice.
    const client = chain({ eth_getTransactionReceipt: () => sealedBundle([userOpLog(true)]) });
    const settled = await settleUserOperation(client, USER_OP, preconfirmedFailure);
    expect(settled.success).toBe(true);
    expect(settled.receipt.blockHash).toBe(SEALED);
  });

  it('confirms the failure from the sealed bundle', async () => {
    const client = chain({ eth_getTransactionReceipt: () => sealedBundle([userOpLog(false)]) });
    await expect(settleUserOperation(client, USER_OP, preconfirmedFailure)).resolves.toMatchObject({ success: false });
  });

  it('ignores a look-alike event from a contract other than the EntryPoint', async () => {
    const client = chain({ eth_getTransactionReceipt: () => sealedBundle([userOpLog(true, OTHER)]) });
    await expect(settleUserOperation(client, USER_OP, preconfirmedFailure)).rejects.toMatchObject({
      code: GIWAErrorCode.TX_NOT_CONFIRMED,
      details: { userOpHash: USER_OP },
    });
  });

  it("uses the smart account's EntryPoint, even when the bundle went through a wrapper", async () => {
    // receipt.to is the wrapper; the event comes from the EntryPoint it called.
    const WRAPPER = '0x' + '99'.repeat(20);
    const client = chain({ eth_getTransactionReceipt: () => ({ ...sealedBundle([userOpLog(true)]), to: WRAPPER }) });
    const settled = await settleUserOperation(client, USER_OP, preconfirmedFailure, { entryPoint: ENTRY_POINT });
    expect(settled.success).toBe(true);
  });

  it('does not take a sealed bundle receipt for another transaction', async () => {
    const client = chain({ eth_getTransactionReceipt: () => ({ ...sealedBundle([userOpLog(true)]), transactionHash: '0x' + 'ab'.repeat(32) }) });
    await expect(settleUserOperation(client, USER_OP, preconfirmedFailure)).rejects.toMatchObject({
      code: GIWAErrorCode.TX_NOT_CONFIRMED,
    });
  });

  it("uses the client's own getTransactionReceipt when an extension replaced it", async () => {
    // The transport has nothing yet; the extended action already has the sealed bundle.
    const client = chain({ eth_getTransactionReceipt: () => null }).extend(() => ({
      getTransactionReceipt: async () => formatTransactionReceipt(sealedBundle([userOpLog(true)]) as never),
    }));
    await expect(settleUserOperation(client, USER_OP, preconfirmedFailure)).resolves.toMatchObject({ success: true });
  });

  it('is TX_NOT_CONFIRMED for a failure when there is no RPC client', async () => {
    await expect(settleUserOperation(undefined, USER_OP, preconfirmedFailure)).rejects.toMatchObject({
      code: GIWAErrorCode.TX_NOT_CONFIRMED,
    });
  });

  it('is TX_NOT_CONFIRMED when the sealed bundle cannot be read in time', async () => {
    const client = chain({ eth_getTransactionReceipt: () => ({ ...sealedBundle([]), blockHash: PROVISIONAL }) });
    await expect(settleUserOperation(client, USER_OP, preconfirmedFailure, { timeoutMs: 300 })).rejects.toMatchObject({
      code: GIWAErrorCode.TX_NOT_CONFIRMED,
      details: { userOpHash: USER_OP },
    });
  });
});
