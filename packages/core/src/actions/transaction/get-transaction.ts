import {
  BaseError,
  BlockNotFoundError,
  formatEther,
  decodeFunctionData,
  parseEventLogs,
  slice,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
} from 'viem';
import type { Abi, AbiFunction, Hex } from 'viem';
import type { GIWAClient } from '../../client/types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { resolveABI } from '../abi';
import type {
  GetTransactionParams,
  TransactionInclusion,
  TransactionInfo,
  DecodedCall,
  DecodedLog,
  RawLog,
} from './types';

/**
 * The block timestamp op-reth attaches to transaction objects, if present.
 * viem formats it to a bigint but does not declare it on the Transaction type.
 */
function txBlockTimestamp(tx: object): bigint | undefined {
  const value = (tx as { blockTimestamp?: unknown }).blockTimestamp;
  return typeof value === 'bigint' ? value : undefined;
}

/**
 * Fetch a transaction by hash and optionally decode its calldata and logs.
 *
 * @param client - GIWA client with publicClient and chain.
 * @param params - Transaction hash, optional ABI, and autoResolve flag.
 * @returns Fully populated {@link TransactionInfo} (nullable fields are null when tx is pending).
 * @throws {@link GIWAError} with code `TX_NOT_FOUND` when the hash doesn't exist on-chain.
 * @throws {@link GIWAError} with code `TX_QUERY_FAILED` for RPC or decoding failures.
 *
 * @example
 * ```ts
 * const info = await getTransaction(client, { hash: '0x...', autoResolve: true });
 * console.log(info.status); // 'success' | 'reverted' | 'pending'
 * ```
 */
export async function getTransaction(
  client: GIWAClient,
  params: GetTransactionParams,
): Promise<TransactionInfo> {
  try {
    // 1. Fetch transaction
    const tx = await client.publicClient.getTransaction({ hash: params.hash });

    // 2. Fetch receipt (null = pending: TransactionReceiptNotFoundError expected)
    let receipt = null;
    try {
      receipt = await client.publicClient.getTransactionReceipt({ hash: params.hash });
    } catch (err) {
      if (!(err instanceof TransactionReceiptNotFoundError)) throw err;
    }

    // 3. Fetch block for timestamp (only for tx with a blockHash)
    //
    // A Flashblocks preconfirmation gives the transaction a block number and a
    // provisional block hash before that block is sealed. Looking the hash up then
    // fails with BlockNotFoundError — and the hash changes on every query, so it
    // never resolves. That is not an error: report the transaction as
    // preconfirmed and take the timestamp from the transaction itself (op-reth
    // returns `blockTimestamp`).
    //
    // The receipt is fetched after the transaction, so if the block was sealed in
    // between, the receipt already carries the sealed block while the transaction
    // object still has the provisional hash. Use the receipt's block when there is
    // one, so status, logs, and inclusion all describe the same block — as a pair:
    // falling back field by field could join the receipt's height to the
    // transaction's hash.
    const source = receipt ?? tx;
    const blockHash = source.blockHash ?? null;
    let block = null;
    if (blockHash) {
      try {
        block = await client.publicClient.getBlock({ blockHash });
      } catch (err) {
        // Not found: a provisional (preconfirmation) hash.
        if (!(err instanceof BlockNotFoundError)) throw err;
      }
    }
    // A height the receipt left out is taken from the block read by its hash.
    const blockNumber = source.blockNumber ?? block?.number ?? null;
    // A receipt with no height at all cannot be placed: reported as "pending" it
    // would send a diagnosis replaying a reverted transaction at the latest block.
    if (receipt && blockNumber === null) {
      throw new GIWAError({
        code: GIWAErrorCode.TX_QUERY_FAILED,
        message: `The RPC returned a receipt for ${params.hash} without a block number.`,
        details: { hash: params.hash },
      });
    }
    // The transaction's own timestamp is only used when it describes the same
    // height as the receipt: a re-preconfirmation can put the receipt at N+1 while
    // the transaction object still says N. The same height is enough even if the
    // block at N was replaced: an OP Stack L2 block's timestamp is fixed by its
    // height (genesis time + N × block time), so every block at N has the same one.
    const timestamp = block?.timestamp
      ?? (tx.blockNumber === blockNumber ? txBlockTimestamp(tx) : undefined)
      ?? null;

    // 4. Determine effective ABI (provided > autoResolve > none)
    let effectiveAbi = params.abi;
    if (!effectiveAbi && params.autoResolve && tx.to) {
      const calldataSelector = tx.input !== '0x'
        ? slice(tx.input, 0, 4)
        : undefined;
      effectiveAbi = await resolveABI(tx.to, {
        chain: client.chain,
        calldataSelector,
      }) ?? undefined;
    }

    // 5–6. Decode calldata and logs with the ABI, if there is one
    const { decodedCall, logs } = decodeWith(effectiveAbi, tx.input, receipt?.logs ?? null);

    // 7. Determine status
    const status: 'pending' | 'success' | 'reverted' =
      receipt === null
        ? 'pending'
        : receipt.status === 'success'
          ? 'success'
          : 'reverted';

    // 'sealed' only when the block was actually read by its hash. A height with no
    // usable hash proves nothing, so it stays 'preconfirmed' (not final).
    const inclusion: TransactionInclusion =
      blockNumber === null ? 'pending' : block ? 'sealed' : 'preconfirmed';

    return {
      hash: tx.hash,
      from: tx.from,
      to: tx.to,
      nonce: tx.nonce,
      valueWei: tx.value,
      valueEth: formatEther(tx.value),
      status,
      inclusion,
      blockNumber,
      // A preconfirmed block hash is provisional: it changes on every query and
      // never resolves to a block. Returning it would invite a lookup that fails.
      blockHash: block ? blockHash : null,
      timestamp,
      datetime: timestamp !== null ? new Date(Number(timestamp) * 1000).toISOString() : null,
      gasLimit: tx.gas,
      gasUsed: receipt?.gasUsed ?? null,
      effectiveGasPrice: receipt?.effectiveGasPrice ?? null,
      data: tx.input,
      decodedCall,
      logs,
    };
  } catch (error) {
    if (error instanceof GIWAError) throw error;

    if (error instanceof TransactionNotFoundError) {
      // Right after sending, this is often temporary: nodes that only forward to
      // the sequencer no longer keep the transaction in a local mempool (op-reth),
      // so it is invisible until the sequencer preconfirms it.
      throw new GIWAError({
        code: GIWAErrorCode.TX_NOT_FOUND,
        message:
          `Transaction not found: ${params.hash}. ` +
          'If it was just sent, it may not have reached this node yet — retry in a few seconds.',
        cause: error,
        details: { hash: params.hash },
      });
    }

    throw new GIWAError({
      code: GIWAErrorCode.TX_QUERY_FAILED,
      message:
        error instanceof BaseError
          ? `Transaction query failed: ${error.shortMessage}`
          : 'Failed to query transaction.',
      cause: error instanceof Error ? error : undefined,
      details: { hash: params.hash },
    });
  }
}

/** A log as the receipt has it, before decoding. */
type ReceiptLog = { address: RawLog['address']; topics: readonly Hex[]; data: Hex; logIndex: number | null };

/** The calldata and logs decoded with `abi` (raw where it does not match, or without one). */
function decodeWith(
  abi: Abi | undefined,
  input: Hex,
  receiptLogs: readonly ReceiptLog[] | null,
): { decodedCall: DecodedCall | null; logs: Array<DecodedLog | RawLog> | null } {
  let decodedCall: DecodedCall | null = null;
  if (abi && input !== '0x') {
    try {
      const { functionName, args } = decodeFunctionData({ abi, data: input });
      const abiFunction = abi.find(
        (item): item is AbiFunction => item.type === 'function' && 'name' in item && item.name === functionName,
      );
      decodedCall = {
        functionName,
        args: args ?? [],
        inputs: abiFunction?.inputs?.map((i) => ({ name: i.name ?? '', type: i.type })) ?? [],
        selector: slice(input, 0, 4),
      };
    } catch {
      // ABI doesn't match calldata — decodedCall stays null
    }
  }

  if (!receiptLogs) return { decodedCall, logs: null };
  const raw = (log: ReceiptLog): RawLog => ({
    address: log.address,
    topics: [...log.topics],
    data: log.data,
    logIndex: log.logIndex ?? 0,
  } as RawLog);
  if (!abi || receiptLogs.length === 0) return { decodedCall, logs: receiptLogs.map(raw) };
  const decoded = parseEventLogs({ abi, logs: receiptLogs as never, strict: false });
  const decodedByIndex = new Map(decoded.map((d) => [d.logIndex, d]));
  return {
    decodedCall,
    logs: receiptLogs.map((log) => {
      const match = decodedByIndex.get(log.logIndex as number);
      if (!match) return raw(log);
      return {
        eventName: match.eventName as string,
        args: match.args as Record<string, unknown>,
        address: match.address,
        logIndex: match.logIndex ?? 0,
      } as DecodedLog;
    }),
  };
}

/**
 * `info` — read without an ABI — with its calldata and logs decoded by `abi`.
 * For a caller that reads the chain first and resolves the ABI once afterwards.
 *
 * @internal
 */
export function decodeTransactionInfo(info: TransactionInfo, abi: Abi): TransactionInfo {
  const rawLogs = info.logs?.filter((log): log is RawLog => 'topics' in log) ?? null;
  return { ...info, ...decodeWith(abi, info.data, rawLogs) };
}
