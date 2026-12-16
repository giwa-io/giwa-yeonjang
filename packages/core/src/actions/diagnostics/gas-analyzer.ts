import { decodeFunctionResult, encodeFunctionData, formatEther, parseAbi } from 'viem';
import type { Address, Hash, PublicClient } from 'viem';

import type { TransactionInfo } from '../transaction/types';
import { blockStillCanonical } from './pinned-block';
import type { GasAnalysis } from './types';

/** OP Stack GasPriceOracle predeploy. */
const GAS_PRICE_ORACLE: Address = '0x420000000000000000000000000000000000000F';

const gasPriceOracleAbi = parseAbi([
  'function getOperatorFee(uint256 _gasUsed) view returns (uint256)',
]);

/**
 * Fetch the operator fee a transaction paid, from the GasPriceOracle at its block.
 *
 * The operator fee is the third OP Stack fee component, next to the L2 execution
 * fee and the L1 data fee. Its formula changed at Jovian
 * (`gasUsed × scalar / 1e6 + constant` → `gasUsed × scalar × 100 + constant`),
 * so computing it locally would mean tracking which fork each block was in.
 * The oracle already does that: `getOperatorFee(gasUsed)` read at the
 * transaction's block returns exactly what was charged.
 *
 * GIWA currently sets the scalar and constant to 0, so this returns 0 — but the
 * total cost would be understated the moment they are raised.
 *
 * @returns The operator fee in wei, or `null` when it cannot be read (no block
 *   hash, pre-Isthmus blocks, a non-OP-Stack chain, an RPC without block-hash
 *   calls, a rate limit, or another RPC failure).
 * @throws {BlockNotCanonicalError} The block was replaced: the transaction may
 *   be in another block now, so this is not just an unknown fee.
 * @throws {BlockUnconfirmedError} The block was not found, nor any block at its
 *   height: whether the transaction is still there is for the caller to check.
 */
export async function fetchOperatorFee(
  publicClient: PublicClient,
  gasUsed: bigint,
  block: { blockHash: Hash | null; blockNumber: bigint | null },
): Promise<bigint | null> {
  // Pinned to the block by hash (EIP-1898), not by height: if the block at that
  // height were replaced, its fee settings could differ from the ones this
  // transaction paid under. requireCanonical makes such a block an error.
  const { blockHash, blockNumber } = block;
  if (!blockHash || blockNumber === null) return null;
  try {
    // A plain eth_call, decoded here — not readContract, which on an
    // `OffchainLookup` revert follows CCIP Read and sends HTTP requests to
    // whatever URL the RPC's answer names.
    const data = await publicClient.request({
      method: 'eth_call',
      params: [
        { to: GAS_PRICE_ORACLE, data: encodeFunctionData({ abi: gasPriceOracleAbi, functionName: 'getOperatorFee', args: [gasUsed] }) },
        { blockHash, requireCanonical: true },
      ],
    });
    return decodeFunctionResult({ abi: gasPriceOracleAbi, functionName: 'getOperatorFee', data });
  } catch (error) {
    // Throws when the block was replaced or is gone; any other failure is an
    // unknown fee.
    await blockStillCanonical(publicClient, error, { hash: blockHash, number: blockNumber });
    return null;
  }
}

/**
 * Build a comprehensive gas analysis from transaction info and receipt data.
 *
 * Total cost = L2 execution fee + L1 data fee + operator fee, each counted when
 * known. `l1Fee` comes from the OP Stack receipt; `operatorFee` from
 * {@link fetchOperatorFee}.
 */
export function buildGasAnalysis(
  txInfo: TransactionInfo,
  receipt: { l1Fee?: bigint } | null,
  operatorFee: bigint | null = null,
): GasAnalysis {
  const gasUsed = txInfo.gasUsed ?? 0n;
  const gasLimit = txInfo.gasLimit;

  const gasUsagePercent =
    gasLimit > 0n ? Number((gasUsed * 10000n) / gasLimit) / 100 : 0;

  // Out-of-gas: transaction must have reverted AND consumed all available gas.
  // EVM stops execution exactly when gas hits 0, so gasUsed === gasLimit.
  // Guard gasLimit > 0n to avoid false positive on zero-gas-limit edge case.
  const isOutOfGas = txInfo.status === 'reverted' && gasLimit > 0n && gasUsed === gasLimit;

  // Extract OP Stack L1 fee from receipt (null if not OP Stack or field missing)
  const l1Fee: bigint | null = receipt?.l1Fee ?? null;

  const l2Cost = gasUsed * (txInfo.effectiveGasPrice ?? 0n);
  const totalCostWei = l2Cost + (l1Fee ?? 0n) + (operatorFee ?? 0n);
  const totalCostEth = formatEther(totalCostWei);

  return {
    gasLimit,
    gasUsed,
    gasUsagePercent,
    isOutOfGas,
    effectiveGasPrice: txInfo.effectiveGasPrice,
    l1Fee,
    operatorFee,
    totalCostWei,
    totalCostEth,
  };
}
