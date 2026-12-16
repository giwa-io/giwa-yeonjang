import { describe, it, expect, vi } from 'vitest';

import { executeCall } from '../../src/actions/execute';
import {
  createMockGIWAClient,
  createMockBrowserGIWAClient,
} from '../helpers/mock-transport';

// Hardhat account #0 address (shared by both the local and the browser mock,
// since the browser mock derives its address from the same key).
const RECIPIENT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

/** Receipt shape (RPC-encoded) used so `waitForTransactionReceipt` resolves. */
function successReceipt(txHash: string) {
  return {
    transactionHash: txHash,
    blockHash: '0x' + 'bb'.repeat(32),
    blockNumber: '0x1',
    contractAddress: null,
    cumulativeGasUsed: '0x5208',
    effectiveGasPrice: '0x3B9ACA00',
    from: '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
    gasUsed: '0x5208',
    logs: [],
    logsBloom: '0x' + '00'.repeat(256),
    status: '0x1',
    to: RECIPIENT.toLowerCase(),
    transactionIndex: '0x0',
    type: '0x2',
  };
}

/**
 * These tests prove that `executeCall` routing is driven by the account *type*,
 * not by a forced code path:
 *   - a `json-rpc` account (browser wallet) → `eth_sendTransaction` (wallet signs)
 *   - a `local` account (private key)       → `eth_sendRawTransaction` (we sign)
 *
 * The mock transport throws "Unhandled RPC method: <m>" for any method without a
 * handler, so an unexpected routing (e.g. eth_sendRawTransaction on the browser
 * client) surfaces immediately as a thrown error.
 */
describe('executeCall — account-type-driven send routing', () => {
  it('routes a json-rpc (browser wallet) account to eth_sendTransaction', async () => {
    const TX_HASH = '0x' + 'cc'.repeat(32);
    const sendTransaction = vi.fn(() => TX_HASH);
    const sendRawTransaction = vi.fn(() => TX_HASH);

    const client = createMockBrowserGIWAClient({
      eth_sendTransaction: sendTransaction,
      // Intentionally provided: if routing were wrong and this were called, the
      // assertion below (not called) would catch it instead of throwing.
      eth_sendRawTransaction: sendRawTransaction,
      eth_getTransactionReceipt: () => successReceipt(TX_HASH),
    });

    const result = await executeCall(client, {
      to: RECIPIENT,
      value: 0n,
    });

    expect(result.hash).toBe(TX_HASH);
    expect(sendTransaction).toHaveBeenCalledTimes(1);
    expect(sendRawTransaction).not.toHaveBeenCalled();
  });

  it('routes a local (private key) account to eth_sendRawTransaction', async () => {
    const TX_HASH = '0x' + 'ab'.repeat(32);
    const sendTransaction = vi.fn(() => TX_HASH);
    const sendRawTransaction = vi.fn(() => TX_HASH);

    const client = createMockGIWAClient({
      eth_getTransactionCount: () => '0x0',
      eth_sendTransaction: sendTransaction,
      eth_sendRawTransaction: sendRawTransaction,
      eth_getTransactionReceipt: () => successReceipt(TX_HASH),
      eth_chainId: () => '0x164AE',
      eth_maxPriorityFeePerGas: () => '0x1',
      eth_estimateGas: () => '0x5208',
      eth_getBlockByNumber: () => ({
        baseFeePerGas: '0x3B9ACA00',
        number: '0x1',
        hash: '0x' + 'cc'.repeat(32),
        timestamp: '0x60000000',
        gasLimit: '0x1C9C380',
        gasUsed: '0x5208',
      }),
    });

    const result = await executeCall(client, {
      to: RECIPIENT,
      value: 0n,
    });

    expect(result.hash).toBe(TX_HASH);
    expect(sendRawTransaction).toHaveBeenCalledTimes(1);
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it('forwards to/value/data/from in the eth_sendTransaction payload (browser wallet)', async () => {
    const TX_HASH = '0x' + 'cc'.repeat(32);
    let payload: Record<string, unknown> | undefined;
    const DATA = ('0x' + 'de'.repeat(4)) as `0x${string}`;
    const VALUE = 1000000000000000n; // 0.001 ETH

    const client = createMockBrowserGIWAClient({
      eth_sendTransaction: (tx: Record<string, unknown>) => {
        payload = tx;
        return TX_HASH;
      },
      eth_getTransactionReceipt: () => successReceipt(TX_HASH),
    });

    await executeCall(client, { to: RECIPIENT, value: VALUE, data: DATA });

    expect(payload).toBeDefined();
    // from must be the connected wallet; to/data forwarded verbatim; value hex-encoded.
    expect((payload!.from as string).toLowerCase()).toBe(client.address.toLowerCase());
    expect((payload!.to as string).toLowerCase()).toBe(RECIPIENT.toLowerCase());
    expect(payload!.data).toBe(DATA);
    expect(BigInt(payload!.value as string)).toBe(VALUE);
  });
});
