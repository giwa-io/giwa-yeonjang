import { isHex, parseTransaction } from 'viem';
import type { Address, Hash, Hex, Transport } from 'viem';

import { checkSubmissionAnswer, signedTransactionHash } from '../submission';

/**
 * A transaction this SDK signed and sent, as viem's receipt wait needs it to find
 * a replacement (`waitForTransactionReceipt`'s `replacement`): a node that never
 * returned the transaction — a forwarding node before its preconfirmation, or
 * one that dropped it once replaced — gives the wait nothing to go by but the
 * hash, and a hash says nothing of the sender and nonce a replacement shares.
 */
export interface SignedTransaction {
  from: Address;
  nonce: number;
  to: Address | null;
  value: bigint;
  input: Hex;
}

/** Recently signed transactions by hash; taken once their wait starts. */
const signed = new Map<Hash, SignedTransaction>();
/** Bounds the record for transactions sent through the client but waited on elsewhere. */
const KEPT = 64;

function remember(from: Address | undefined, raw: unknown): void {
  if (!from || typeof raw !== 'string' || !isHex(raw) || raw.length <= 2) return;
  try {
    const tx = parseTransaction(raw);
    // viem types the nonce optional; a signed transaction always encodes one (0 as empty).
    /* c8 ignore next */
    if (tx.nonce === undefined) return;
    signed.set(signedTransactionHash(raw)!, { from, nonce: tx.nonce, to: tx.to ?? null, value: tx.value ?? 0n, input: tx.data ?? '0x' });
    if (signed.size > KEPT) signed.delete(signed.keys().next().value!);
  } catch {
    // Not a transaction viem can read: nothing to remember, and the submission goes on as is.
  }
}

/** The fields of a transaction this SDK signed and sent, once (see {@link SignedTransaction}). */
export function takeSignedTransaction(hash: Hash): SignedTransaction | undefined {
  if (typeof hash !== 'string') return undefined;
  const key = hash.toLowerCase() as Hash;
  const fields = signed.get(key);
  signed.delete(key);
  return fields;
}

/**
 * A private-key account's wallet transport that remembers each transaction it
 * hands over signed (`eth_sendRawTransaction`) — its sender from the client's
 * account, the rest from the signed bytes — and takes an answer that is not its
 * hash as lost (`TX_NOT_CONFIRMED`, with the hash of what was sent).
 */
export function rememberSignedTransactions(transport: Transport): Transport {
  return (config) => {
    const inner = transport(config);
    const from = config.account?.address;
    return {
      ...inner,
      request: (async (args, options) => {
        if (args.method !== 'eth_sendRawTransaction') return inner.request(args, options);
        remember(from, (args.params as unknown[] | undefined)?.[0]);
        const answer = await inner.request(args, options);
        // Not the hash of what was sent: unconfirmed, with that hash to look up.
        checkSubmissionAnswer(args.method, args.params, answer);
        return answer;
      }) as typeof inner.request,
    };
  };
}
