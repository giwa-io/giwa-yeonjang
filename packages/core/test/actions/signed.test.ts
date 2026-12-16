import { describe, it, expect } from 'vitest';
import { custom, isHex, keccak256 } from 'viem';
import type { Hex } from 'viem';
import { giwaSepolia } from 'viem/chains';

import { createLocalAccount } from '@giwa-io/core';
import { rememberSignedTransactions, takeSignedTransaction } from '../../src/actions/transaction/signed';

const account = createLocalAccount({ privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' });
const TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

function transport(from: { address: `0x${string}` } | null = account) {
  const sent: unknown[] = [];
  const t = rememberSignedTransactions(custom({
    // A node that answers with the hash of what it got.
    request: async ({ params }: { params?: unknown[] }) => {
      const raw = params?.[0];
      sent.push(raw);
      return typeof raw === 'string' && isHex(raw) && raw.length > 2 ? keccak256(raw) : '0x' + 'ab'.repeat(32);
    },
  }))({ account: (from ?? undefined) as never, chain: giwaSepolia });
  return { request: (raw: unknown) => t.request({ method: 'eth_sendRawTransaction', params: [raw] } as never), sent };
}

const sign = (fields: Record<string, unknown>) => account.signTransaction({ chainId: giwaSepolia.id, type: 'eip1559', maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, gas: 21_000n, ...fields } as never);

describe('rememberSignedTransactions', () => {
  it("remembers a signed transaction's sender, nonce, recipient, value and calldata by its hash — once", async () => {
    const raw = await sign({ nonce: 7, to: TO, value: 5n, data: '0x1234' });
    const { request, sent } = transport();
    await request(raw);
    expect(sent).toEqual([raw]);
    expect(takeSignedTransaction(keccak256(raw).toUpperCase().replace('0X', '0x') as Hex)).toEqual({
      // As the signed bytes have it (lowercase), the way an RPC returns the replacement.
      from: account.address, nonce: 7, to: TO.toLowerCase(), value: 5n, input: '0x1234',
    });
    expect(takeSignedTransaction(keccak256(raw))).toBeUndefined();
  });

  it('fills what the transaction leaves out: no recipient (a deployment), no value, no calldata', async () => {
    const raw = await sign({ nonce: 1 });
    await transport().request(raw);
    expect(takeSignedTransaction(keccak256(raw))).toEqual({ from: account.address, nonce: 1, to: null, value: 0n, input: '0x' });
  });

  it.each([
    ['not a string', 42],
    ['not hex', 'hello'],
    ['empty', '0x'],
    ['not a transaction', '0xdeadbeef'],
  ])('passes a parameter that is %s through without remembering it', async (_, raw) => {
    const { request, sent } = transport();
    await request(raw);
    expect(sent).toEqual([raw]);
    if (typeof raw === 'string' && raw.length > 2) expect(takeSignedTransaction(keccak256(raw as Hex))).toBeUndefined();
  });

  it('remembers nothing without an account to name the sender', async () => {
    const raw = await sign({ nonce: 2, to: TO });
    await transport(null).request(raw);
    expect(takeSignedTransaction(keccak256(raw))).toBeUndefined();
  });

  it('keeps the most recent 64, dropping the oldest', async () => {
    const raws = await Promise.all(Array.from({ length: 65 }, (_, nonce) => sign({ nonce: 100 + nonce, to: TO })));
    const { request } = transport();
    for (const raw of raws) await request(raw);
    expect(takeSignedTransaction(keccak256(raws[0]))).toBeUndefined();
    expect(takeSignedTransaction(keccak256(raws[64]))).toMatchObject({ nonce: 164 });
  });

  it("takes an answer that is not the signed transaction's hash as lost, with that hash", async () => {
    const raw = await sign({ nonce: 3, to: TO });
    const t = rememberSignedTransactions(custom({ request: async () => null }))({ account: account as never, chain: giwaSepolia });
    await expect(t.request({ method: 'eth_sendRawTransaction', params: [raw] } as never)).rejects.toMatchObject({
      name: 'SubmissionAnswerLostError',
      hash: keccak256(raw),
    });
  });

  it('leaves other requests alone', async () => {
    const t = rememberSignedTransactions(custom({ request: async () => '0x1' }))({ account: account as never, chain: giwaSepolia });
    await expect(t.request({ method: 'eth_chainId' } as never)).resolves.toBe('0x1');
  });
});
