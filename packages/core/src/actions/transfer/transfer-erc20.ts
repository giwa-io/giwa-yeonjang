import { isAddress, getAddress, encodeFunctionData, BaseError } from 'viem';

import type { GIWAClient } from '../../client/types';
import type { TransferErc20Params, TransferResult } from './types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { erc20Abi } from '../../resources/erc20-abi';
import { executeCall, revertedCall } from '../execute';
import { waitForReceipt } from '../transaction/inclusion';
import { submit } from '../submission';
import { parseExactAmount } from './amount';

/**
 * Transfer ERC-20 tokens from the client's account to a recipient address.
 *
 * For EOA clients, uses `simulateContract` as a pre-flight check before
 * executing the actual `writeContract` call. For SmartAccount clients,
 * encodes the ERC-20 transfer as calldata and sends via UserOperation.
 *
 * Accepts amount as either a raw `bigint` (smallest unit) or a human-readable
 * `string` (e.g. `"1.5"`). String amounts trigger an on-chain `decimals()` read
 * and are converted exactly: one that cannot be expressed in the token's smallest
 * unit (more decimal places than `decimals`, not counting trailing zeros) is
 * rejected rather than rounded (`"1.5"` of a 0-decimal token would otherwise send 2).
 *
 * @param client - The GIWA client with wallet and public capabilities.
 * @param params - Transfer parameters (token address, recipient address, and amount).
 * @returns The transaction hash, receipt, and convenience from/to addresses.
 *
 * @throws {GIWAError} `TRANSFER_INVALID_ADDRESS` if `token` or `to` is not a valid address.
 * @throws {GIWAError} `TRANSFER_INVALID_AMOUNT` if amount is zero, negative, unparseable, or
 *   cannot be expressed exactly in the token's smallest unit.
 * @throws {GIWAError} `TRANSFER_FAILED` if simulation reverts, transaction reverts, or an RPC error occurs.
 *
 * @example
 * ```ts
 * const result = await transferErc20(client, {
 *   token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC
 *   to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
 *   amount: '1.0', // 1 USDC — decimals fetched automatically
 * });
 * console.log(result.hash); // 0x...
 * ```
 */
export async function transferErc20(
  client: GIWAClient,
  params: TransferErc20Params,
): Promise<TransferResult> {
  // 1. Validate token address
  if (!isAddress(params.token)) {
    throw new GIWAError({
      code: GIWAErrorCode.TRANSFER_INVALID_ADDRESS,
      message: 'Invalid token contract address.',
      details: { field: 'token', received: params.token },
    });
  }

  // 2. Validate recipient address
  if (!isAddress(params.to)) {
    throw new GIWAError({
      code: GIWAErrorCode.TRANSFER_INVALID_ADDRESS,
      message: 'Invalid recipient address.',
      details: { field: 'recipient', received: params.to },
    });
  }

  // 3. Resolve amount: string → on-chain decimals + exact parse, bigint → as-is
  let resolvedAmount: bigint;

  if (typeof params.amount === 'string') {
    if (params.amount.trim() === '') {
      throw new GIWAError({
        code: GIWAErrorCode.TRANSFER_INVALID_AMOUNT,
        message: 'Transfer amount must be a non-empty numeric string.',
        details: { received: params.amount },
      });
    }

    try {
      const decimals = await client.publicClient.readContract({
        address: getAddress(params.token),
        abi: erc20Abi,
        functionName: 'decimals',
      });
      resolvedAmount = parseExactAmount(params.amount, decimals, 'this token');
    } catch (error) {
      if (error instanceof GIWAError) throw error;
      throw new GIWAError({
        code: GIWAErrorCode.TRANSFER_INVALID_AMOUNT,
        message: 'Invalid ERC-20 amount string. Expected a numeric value (e.g. "1.5").',
        details: { received: params.amount },
      });
    }
  } else {
    resolvedAmount = params.amount;
  }

  // 4. Validate amount > 0
  if (resolvedAmount <= 0n) {
    throw new GIWAError({
      code: GIWAErrorCode.TRANSFER_INVALID_AMOUNT,
      message: 'Transfer amount must be greater than zero.',
      details: { received: resolvedAmount.toString() },
    });
  }

  // 5. Execute transfer
  try {
    const normalizedToken = getAddress(params.token);
    const normalizedTo = getAddress(params.to);

    // SmartAccount path: encode ERC-20 transfer calldata and send via bundler.
    // simulateContract pre-flight is skipped — the bundler performs its own
    // gas estimation and validation during sendUserOperation.
    if (client.bundlerClient) {
      const data = encodeFunctionData({
        abi: erc20Abi,
        functionName: 'transfer',
        args: [normalizedTo, resolvedAmount],
      });

      const result = await executeCall(client, {
        to: normalizedToken,
        value: 0n,
        data,
      });
      const { hash, receipt } = result;

      if (receipt.status === 'reverted') {
        const reverted = revertedCall(result, 'ERC-20 transfer', 'ERC-20 transfer transaction reverted.');
        throw new GIWAError({
          code: GIWAErrorCode.TRANSFER_FAILED,
          message: reverted.message,
          details: { ...reverted.details, token: normalizedToken },
        });
      }

      return {
        hash,
        receipt,
        ...(result.userOpHash && { userOpHash: result.userOpHash }),
        from: getAddress(client.address),
        to: normalizedTo,
      };
    }

    // EOA path: pre-flight simulation + writeContract
    const { request } = await client.publicClient.simulateContract({
      address: normalizedToken,
      abi: erc20Abi,
      functionName: 'transfer',
      args: [normalizedTo, resolvedAmount],
      account: client.account,
    });

    const sentHash = await submit(() => client.walletClient!.writeContract(request), 'transaction', client);

    const receipt = await waitForReceipt(client.publicClient, sentHash);
    // The executed transaction — differs from sentHash after a speed-up.
    const hash = receipt.transactionHash;

    if (receipt.status === 'reverted') {
      throw new GIWAError({
        code: GIWAErrorCode.TRANSFER_FAILED,
        message: 'ERC-20 transfer transaction reverted.',
        details: { hash, token: normalizedToken },
      });
    }

    return {
      hash,
      receipt,
      from: getAddress(client.address),
      to: normalizedTo,
    };
  } catch (error) {
    // Re-throw GIWAError without wrapping
    if (error instanceof GIWAError) throw error;

    // Wrap unexpected errors
    throw new GIWAError({
      code: GIWAErrorCode.TRANSFER_FAILED,
      message: error instanceof BaseError
        ? `ERC-20 transfer failed: ${error.shortMessage}`
        : 'Failed to transfer ERC-20 token.',
      cause: error instanceof Error ? error : undefined,
      details: { token: params.token, to: params.to },
    });
  }
}
