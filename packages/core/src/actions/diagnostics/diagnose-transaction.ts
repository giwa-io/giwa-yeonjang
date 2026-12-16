import { BaseError, slice, TransactionReceiptNotFoundError } from 'viem';
import type { Abi, Hex } from 'viem';

import type { GIWAReadClient } from '../../client/types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { resolveABI } from '../abi';
import { decodeTransactionInfo, getTransaction } from '../transaction/get-transaction';
import { waitForBlockSealed, withDeadline } from '../transaction/inclusion';
import { decodeRevertData, replayRevert } from './revert-decoder';
import { BlockNotCanonicalError, BlockUnconfirmedError } from './pinned-block';
import { buildGasAnalysis, fetchOperatorFee } from './gas-analyzer';
import { traceTransaction } from './trace-analyzer';
import { generateSuggestion } from './suggestion';
import { GAS_CAP_CHAIN_IDS } from './constants';
import type {
  DiagnosedTransaction,
  DiagnoseTransactionParams,
  DecodedError,
  FailureType,
} from './types';

/** How long diagnosis waits for a preconfirmed transaction's block to seal. */
const SEAL_WAIT_MS = 5_000;
/** Pause between re-fetches that keep finding a preconfirmation at a sealed height. */
const REFETCH_PAUSE_MS = 250;

/**
 * Diagnose a transaction by hash.
 *
 * Orchestrates getTransaction, eth_call replay for revert data extraction,
 * error decoding via the ABI resolve chain, gas analysis with OP Stack L1 fee,
 * optional execution tracing, and actionable suggestion generation.
 *
 * @param client - Read-only client with publicClient and chain.
 * @param params - Transaction hash and optional ABI for error decoding.
 * @returns A DiagnosedTransaction combining TransactionInfo with diagnosis result.
 * @throws {@link GIWAError} with code `DIAG_TX_PENDING` for pending transactions.
 * @throws {@link GIWAError} with code `TX_NOT_FOUND` when hash doesn't exist (propagated).
 * @throws {@link GIWAError} with code `TX_QUERY_FAILED` for other failures.
 */
export async function diagnoseTransaction(
  client: GIWAReadClient,
  params: DiagnoseTransactionParams,
): Promise<DiagnosedTransaction> {
  try {
    // 1. Fetch transaction info (propagates TX_NOT_FOUND). Chain data only: the
    // ABI is resolved once the block is settled (below) — an explorer lookup on
    // every round would eat into the seal wait, and a slow explorer would turn a
    // sealed transaction into "not sealed yet".
    const fetchInfo = () => getTransaction(
      client as Parameters<typeof getTransaction>[0],
      { hash: params.hash, abi: params.abi },
    );
    let txInfo = await fetchInfo();

    // 1b. Preconfirmed: wait for the block to seal, then fetch again.
    //
    // A Flashblocks preconfirmation has a receipt but no sealed block yet. The
    // eth_call replay below runs at that block number and fails with "block not
    // found" — which used to surface as "reverted with no reason", a wrong
    // answer rather than an error. GIWA seals every second, so waiting briefly
    // gives the real diagnosis; it also replaces the provisional block hash.
    //
    // Keep waiting while the re-fetched transaction is still preconfirmed: it can
    // be preconfirmed again at a later height (N+1) after N seals. One deadline
    // covers every round, so the total wait stays at SEAL_WAIT_MS.
    // The deadline also bounds the re-fetch: a slow RPC must not stretch the wait.
    //
    // When the block at that height is already sealed but the re-fetch still
    // shows a preconfirmation there (the RPC has not caught up), waiting for the
    // seal returns at once; pause between rounds so the loop does not hammer a
    // rate-limited RPC for the whole five seconds. Any height already waited for
    // is sealed, not just the last one — a load-balanced RPC can answer 5, 6, 5,
    // 6 — so only a higher block than any seen skips the pause. The pause spaces
    // rounds REFETCH_PAUSE_MS apart from the start of the last one: a round that
    // already took that long is not followed by more waiting.
    const deadline = Date.now() + SEAL_WAIT_MS;
    let highest: bigint | null = null;
    let roundStart = 0;
    while (txInfo.inclusion === 'preconfirmed') {
      // A preconfirmed transaction has a height (its receipt's block number).
      const height = txInfo.blockNumber!;
      if (highest !== null && height <= highest) {
        const pause = Math.min(REFETCH_PAUSE_MS - (Date.now() - roundStart), deadline - Date.now());
        if (pause > 0) await new Promise((resolve) => setTimeout(resolve, pause));
      }
      if (highest === null || height > highest) highest = height;
      roundStart = Date.now();
      const notSealed = new GIWAError({
        code: GIWAErrorCode.DIAG_TX_PENDING,
        message:
          'Transaction is preconfirmed but its block is not sealed yet. Retry in a few seconds.',
        details: { hash: params.hash, blockNumber: txInfo.blockNumber },
      });
      const remaining = deadline - Date.now();
      const sealed = remaining > 0 &&
        await waitForBlockSealed(client, txInfo.blockNumber!, { timeoutMs: remaining });
      if (!sealed) throw notSealed;
      const refetched = await withDeadline(fetchInfo(), deadline - Date.now());
      if (!refetched) throw notSealed;
      txInfo = refetched;
    }

    // 2. Pending check
    if (txInfo.status === 'pending') {
      throw new GIWAError({
        code: GIWAErrorCode.DIAG_TX_PENDING,
        message: 'Cannot diagnose a pending transaction. Wait for confirmation and retry.',
        details: { hash: params.hash },
      });
    }

    // 2b. Without an ABI of the caller's, resolve one for the calldata and logs —
    // once, for the transaction as it now stands. None found: they stay raw.
    if (!params.abi && txInfo.to) {
      const resolved = await resolveABI(txInfo.to, {
        chain: client.chain,
        calldataSelector: txInfo.data !== '0x' ? slice(txInfo.data, 0, 4) : undefined,
      });
      if (resolved) txInfo = decodeTransactionInfo(txInfo, resolved);
    }

    // 3. Fetch receipt for OP Stack L1 fee fields
    // Everything below must describe the block txInfo came from. A sealed block
    // is still only `unsafe`: if it was replaced in the meantime, the fees, the
    // trace, and the revert reason would describe a different execution.
    const blockChanged = () => new GIWAError({
      code: GIWAErrorCode.DIAG_TX_PENDING,
      message: "The transaction's block changed while it was being diagnosed (a reorg). Retry in a few seconds.",
      details: { hash: params.hash, blockHash: txInfo.blockHash },
    });
    // A receipt that is gone on re-read went with the replaced block.
    const rereadReceipt = () => client.publicClient.getTransactionReceipt({ hash: params.hash }).catch((error) => {
      if (error instanceof TransactionReceiptNotFoundError) throw blockChanged();
      throw error;
    });
    const receipt = await rereadReceipt();
    if (receipt.blockHash !== txInfo.blockHash || receipt.status !== txInfo.status) throw blockChanged();
    // For a call pinned to the block below that failed on it: replaced is a
    // block change; gone with nothing at its height (the head rolled back) is
    // one unless the receipt still points at it — then the value is unknown.
    const onPinnedBlockError = async (error: unknown): Promise<null> => {
      if (error instanceof BlockNotCanonicalError) throw blockChanged();
      if (!(error instanceof BlockUnconfirmedError)) throw error;
      const after = await rereadReceipt();
      // The same block with another outcome is a change too.
      if (after.blockHash !== txInfo.blockHash || after.status !== txInfo.status) throw blockChanged();
      return null;
    };
    // For what a lookup that cannot be pinned to the block returned (the trace
    // takes a hash): is the transaction still where it was? A receipt that is
    // gone or moved is a block change. `false` when the re-read itself failed (a
    // rate limit) — the caller then leaves out what it could not confirm, and
    // keeps the rest: the receipt was confirmed once already.
    const stillInBlock = async (): Promise<boolean> => {
      const after = await rereadReceipt().catch((error: unknown) => {
        if (error instanceof GIWAError && error.code === GIWAErrorCode.DIAG_TX_PENDING) throw error;
        return null;
      });
      if (!after) return false;
      if (after.blockHash !== txInfo.blockHash || after.status !== txInfo.status) throw blockChanged();
      return true;
    };

    // Deposit transactions (type 0x7e) are exempt from the operator fee and from
    // the per-transaction gas cap. viem leaves the OP Stack deposit type as its
    // raw hex on receipts.
    const receiptType = (receipt as { type?: string }).type;
    const isDeposit = receiptType === '0x7e' || receiptType === 'deposit';

    // 4. Build gas analysis (L2 execution + L1 data fee + operator fee). The
    // oracle's getOperatorFee only takes gas used, so it would charge a deposit
    // as if it were a regular transaction — skip it.
    const operatorFee = isDeposit
      ? 0n
      // A successful transaction is not checked again below: a block change
      // here must not become just an unknown fee.
      : await fetchOperatorFee(client.publicClient, txInfo.gasUsed ?? 0n, txInfo).catch(onPinnedBlockError);
    // Deposits pay no L1 data fee either (their gas is bought on L1), and their
    // receipts carry no l1Fee — that is a zero, not an unknown.
    const l1Fee = (receipt as { l1Fee?: bigint }).l1Fee ?? (isDeposit ? 0n : undefined);
    const gasEstimate = buildGasAnalysis(txInfo, { l1Fee }, operatorFee);

    // 5. Trace reverted transactions. Done before revert extraction because the
    // trace's top-level output is the revert data of the transaction as it
    // actually ran — unlike the eth_call replay below, which runs against the
    // state *after* the block and can diverge when an earlier transaction in the
    // same block changed what this one saw.
    let traceResult = txInfo.status === 'reverted'
      ? await traceTransaction(client.publicClient, params.hash)
      : null;
    // debug_traceTransaction takes a hash, not a block: check the transaction is
    // still where it was, so the trace's output belongs to the execution shown.
    // Unconfirmed, the trace is left out — and with it what it would have said
    // about the failure; the replay below is pinned to the block instead.
    if (traceResult?.calls && !(await stillInBlock())) {
      traceResult = { calls: null, revertData: null, unavailableReason: 'unverified' };
    }
    // Nor is a trace whose top-level frame is not this transaction's — its kind,
    // sender, recipient and input — the execution shown, whatever the receipt
    // says: its output and its error are left out, gas verdict included.
    if (traceResult?.calls && !isFrameOf(traceResult.root, txInfo)) {
      traceResult = { calls: null, revertData: null, unavailableReason: 'unverified' };
    }

    // 6. Determine failure type. The trace says how the top-level call ended;
    // "used all of its gas" only stands in without one — a call can use exactly
    // its limit and then REVERT, or hit an invalid opcode.
    // Classified once: an explicit REVERT says so first ("execution reverted: …"),
    // whatever its reason mentions — "out of gas budget" is a revert, not the VM
    // running out of gas.
    const topError = traceResult?.calls?.[0]?.error;
    const explicitRevert = topError !== undefined && /^\s*execution reverted\b/i.test(topError);
    const gasAnalysis = topError
      ? { ...gasEstimate, isOutOfGas: !explicitRevert && /\bout of gas\b/i.test(topError) }
      : gasEstimate;
    let failureType: FailureType;
    if (txInfo.status === 'success') {
      failureType = null;
    } else if (gasAnalysis.isOutOfGas) {
      failureType = 'out-of-gas';
    } else {
      failureType = 'revert';
    }

    // 7. For reverted transactions, extract and decode revert data
    let reason: string | null = null;
    let decodedError: DecodedError | null = null;
    // What is known about the revert data, for the suggestion: only data that did
    // not decode is worth an ABI.
    let revertDataState: 'undecoded' | 'too-short' | 'empty' | 'unknown' | 'not-a-revert' | null = null;
    // Where the reason came from: the trace is the transaction's own execution; a
    // replay runs on the state after its block, where it can fail differently.
    let reasonSource: 'trace' | 'replay' | null = null;
    // What the replay showed, for the suggestion (null when it did not run).
    let replayOutcome: 'reverted' | 'no-data' | 'not-reverted' | 'unread' | null = null;

    if (txInfo.status === 'reverted') {
      const to = txInfo.to;
      if (topError && !explicitRevert) {
        // The trace shows the call stopped another way (out of gas, an invalid
        // opcode, …): that is the cause. A replay could only report another one —
        // it runs on the state after the block, where the call can take a
        // different path.
        reason = topError;
        revertDataState = 'not-a-revert';
        reasonSource = 'trace';
      } else {
        // Prefer the trace's revert data — including an explicit '0x', which
        // means the transaction really returned nothing. Replay only when the
        // trace gave no answer, and never for a contract creation (there is no
        // address to call).
        let revertData: Hex | null = traceResult?.revertData ?? null;
        let unread: string | null = null;
        let replayedRevert = false;
        if (revertData === null && to !== null) {
          // Pinned to the block, not its height — the trace check above does
          // not run when the trace was refused (e.g. rate limited).
          const replayed = await replayRevert(client.publicClient, {
            from: txInfo.from,
            to,
            data: txInfo.data,
            value: txInfo.valueWei,
            gas: txInfo.gasLimit,
            blockNumber: txInfo.blockNumber!,
            blockHash: txInfo.blockHash,
          }).catch(onPinnedBlockError);
          replayOutcome = !replayed || replayed.kind === 'unread'
            ? 'unread'
            : replayed.kind === 'not-reverted' ? 'not-reverted' : replayed.data && replayed.data !== '0x' ? 'reverted' : 'no-data';
          if (!replayed || replayed.kind === 'unread') {
            // Say which way it failed: a trace that came back with no revert data
            // is not an unavailable one, and a different RPC would not help.
            unread = traceResult?.calls
              ? 'Revert reason unknown: the trace has no revert data and the replay failed.'
              : 'Revert reason unknown: it could not be read (the trace is unavailable and the replay failed).';
          } else if (replayed.kind === 'not-reverted') {
            unread = 'Revert reason unknown: replayed on the state after its block, the call does not revert.';
          } else if (!replayed.data || replayed.data === '0x') {
            // No data from the replay is no evidence the transaction itself
            // returned none — the node may have left it out, or the call took
            // another path on the later state.
            unread = 'Revert reason unknown: replayed on the state after its block, the call reverted without revert data.';
          } else {
            revertData = replayed.data;
            replayedRevert = true;
          }
        }

        if (unread) {
          reason = unread;
          revertDataState = 'unknown';
        } else if (revertData && revertData !== '0x') {
          // Determine ABI for error decoding. A failed creation has no deployed
          // code to resolve an ABI from, but standard Error/Panic still decode.
          let effectiveAbi: Abi | undefined = params.abi;

          if (!effectiveAbi && to !== null && revertData.length >= 10) {
            // Try resolving ABI via the resolve chain using error selector
            const errorSelector = slice(revertData, 0, 4);
            const resolved = await resolveABI(to, {
              chain: client.chain,
              calldataSelector: errorSelector,
            });
            effectiveAbi = resolved ?? undefined;
          }

          // Decode revert data
          decodedError = decodeRevertData(revertData, effectiveAbi);
          reasonSource = replayedRevert ? 'replay' : 'trace';

          if (decodedError) {
            // Format reason based on error type
            if (decodedError.errorName === 'Error' && decodedError.args && decodedError.args.length > 0) {
              reason = String(decodedError.args[0]);
            } else if (decodedError.errorName === 'Panic' && decodedError.args && decodedError.args.length > 0) {
              reason = `Panic(${decodedError.args[0]})`;
            } else {
              const formattedArgs = decodedError.args ? decodedError.args.map(String).join(', ') : '';
              reason = `${decodedError.errorName}(${formattedArgs})`;
            }
          } else {
            // Decode failed — use raw hex. An ABI can only help with an error
            // selector (4 bytes) to go by.
            reason = revertData;
            revertDataState = revertData.length >= 10 ? 'undecoded' : 'too-short';
          }
        } else if (to === null) {
          reason = 'Contract creation failed';
          revertDataState = revertData === '0x' ? 'empty' : 'unknown';
          // A trace that shows no output is the evidence, as for a call.
          if (revertData === '0x') reasonSource = 'trace';
        } else {
          // The trace confirms it: it reverted and returned nothing.
          reason = 'Transaction reverted with no reason';
          revertDataState = 'empty';
          reasonSource = 'trace';
        }
      }
    }

    // 7b. Without a trace, nothing after the first receipt check confirmed the
    // transaction is still in its block: the replay is skipped for a creation and
    // gives no data on a refusal (a rate limit). Check once more before reporting
    // it; a receipt that is gone or moved is a block change. A failed re-read
    // itself keeps the diagnosis — the receipt was confirmed once already.
    if (txInfo.status === 'reverted' && !traceResult?.calls) await stillInBlock();

    // 8. Generate suggestion
    const suggestion = generateSuggestion({
      failureType,
      decodedError,
      reason,
      gasAnalysis,
      // The cap only where it is known to be in force, and never for a deposit.
      gasCapApplies: !isDeposit && GAS_CAP_CHAIN_IDS.has(client.chain.id),
      revertDataState,
      reasonSource,
      traceFetched: !!traceResult?.calls,
      traceUnavailableReason: traceResult?.unavailableReason ?? null,
      replayOutcome,
    });

    // 9. Return diagnosed transaction
    return {
      ...txInfo,
      diagnosis: {
        failureType,
        reason,
        reasonSource,
        decodedError,
        gasAnalysis,
        trace: traceResult?.calls ?? null,
        traceUnavailableReason: traceResult?.unavailableReason ?? null,
        suggestion,
      },
    };
  } catch (error) {
    // Re-throw GIWAError instances as-is
    if (error instanceof GIWAError) throw error;

    // Wrap other errors.
    //
    // viem errors go through `shortMessage`, never `message`: the full message embeds
    // the request URL and body, so an RPC endpoint carrying an API key would be
    // copied into GIWAError.message and out through the CLI's --json output.
    // `shortMessage` is the one-line summary with no request detail. Every other
    // action in this package wraps viem errors this way.
    //
    // Non-viem errors keep their message — those come from our own code or the
    // runtime and carry no request detail, and dropping them would leave a bare
    // "Failed to diagnose transaction." with nothing to act on.
    const detail = error instanceof BaseError
      ? error.shortMessage
      : error instanceof Error
        ? error.message
        : null;
    throw new GIWAError({
      code: GIWAErrorCode.TX_QUERY_FAILED,
      message: detail ? `Diagnosis failed: ${detail}` : 'Failed to diagnose transaction.',
      cause: error instanceof Error ? error : undefined,
      details: { hash: params.hash },
    });
  }
}

/**
 * Whether a trace's top-level frame is `tx`'s: a CALL from its sender to its
 * recipient with its input, or a CREATE from its sender with its init code.
 */
function isFrameOf(
  root: { type: string; from: string; to: string | null; input: string } | null | undefined,
  tx: { from: string; to: string | null; data: string },
): boolean {
  if (!root) return false;
  const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
  if (!same(root.from, tx.from) || !same(root.input, tx.data)) return false;
  return tx.to === null ? /^CREATE2?$/i.test(root.type) : /^CALL$/i.test(root.type) && same(root.to, tx.to);
}
