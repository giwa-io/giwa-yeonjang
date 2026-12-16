import { isAddress, getAddress, encodeFunctionData, BaseError } from 'viem';

import type { GIWAClient } from '../../client/types';
import type { WriteContractParams, ContractWriteResult } from './types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { resolveContractParams } from './resolve-params';
import { executeCall, revertedCall } from '../execute';
import { waitForReceipt } from '../transaction/inclusion';
import { submit } from '../submission';

/**
 * Execute a state-changing contract call (write operation).
 *
 * For EOA clients, uses `simulateContract` as a pre-flight check before
 * executing the actual `writeContract` call. For SmartAccount clients,
 * encodes the function call as calldata and sends via UserOperation.
 *
 * Supports three ABI resolution strategies (priority order):
 * 1. `signature` — human-readable function signature
 * 2. `abi` + `functionName` — standard ABI JSON
 * 3. `autoResolve: true` — fetch ABI from Blockscout
 *
 * When both `signature` and `abi` are provided, `signature` takes priority.
 *
 * @param client - The GIWA client with wallet and public capabilities.
 * @param params - Parameters specifying the contract, function, arguments, and optional value.
 * @returns The transaction hash and receipt.
 *
 * @throws {GIWAError} `CONTRACT_INVALID_ADDRESS` if the contract address is invalid.
 * @throws {GIWAError} `CONTRACT_WRITE_FAILED` if simulation reverts, transaction reverts, or an RPC error occurs.
 *
 * @example
 * ```ts
 * const result = await writeContract(client, {
 *   address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
 *   signature: 'transfer(address,uint256)',
 *   args: ['0x70997970C51812dc3A010C7d01b50e0d17dc79C8', 1000000n],
 * });
 * console.log(result.hash); // 0x...
 * ```
 */
export async function writeContract(
  client: GIWAClient,
  params: WriteContractParams,
): Promise<ContractWriteResult> {
  // 1. Validate contract address
  if (!isAddress(params.address)) {
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_INVALID_ADDRESS,
      message: 'Invalid contract address.',
      details: { field: 'address', received: params.address },
    });
  }

  // 2. Validate value is non-negative
  if (params.value !== undefined && params.value < 0n) {
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_WRITE_FAILED,
      message: 'Value must be non-negative.',
      details: { field: 'value', received: params.value.toString() },
    });
  }

  const normalizedAddress = getAddress(params.address);

  // 3. Resolve ABI and function name
  const { abi: effectiveAbi, functionName: effectiveFunctionName } =
    await resolveContractParams(params, normalizedAddress, client.chain);

  // 4. Validate we have enough info to proceed
  if (effectiveAbi && !effectiveFunctionName) {
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_WRITE_FAILED,
      message: 'functionName is required when using abi or autoResolve.',
      details: { address: normalizedAddress },
    });
  }
  if (!effectiveAbi || !effectiveFunctionName) {
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_WRITE_FAILED,
      message: params.autoResolve
        ? `Could not auto-resolve ABI for address ${normalizedAddress}.`
        : 'ABI or function signature required. Provide signature, abi+functionName, or use autoResolve.',
      details: { address: normalizedAddress },
    });
  }

  // 5. Execute the write call
  try {
    // SmartAccount path: encode calldata and send via bundler.
    // simulateContract pre-flight is skipped — the bundler performs its own
    // gas estimation and validation during sendUserOperation.
    if (client.bundlerClient) {
      const data = encodeFunctionData({
        abi: effectiveAbi,
        functionName: effectiveFunctionName,
        args: (params.args ?? []) as readonly unknown[],
      });

      const result = await executeCall(client, {
        to: normalizedAddress,
        value: params.value ?? 0n,
        data,
      });
      const { hash, receipt } = result;

      if (receipt.status === 'reverted') {
        const reverted = revertedCall(result, 'Contract write', 'Contract write transaction reverted.');
        throw new GIWAError({
          code: GIWAErrorCode.CONTRACT_WRITE_FAILED,
          message: reverted.message,
          details: { ...reverted.details, address: normalizedAddress },
        });
      }

      return { hash, receipt, ...(result.userOpHash && { userOpHash: result.userOpHash }) };
    }

    // EOA path: walletClient required
    if (!client.walletClient) {
      throw new GIWAError({
        code: GIWAErrorCode.CONTRACT_WRITE_FAILED,
        message: 'Wallet client is required for EOA contract writes.',
        details: { address: normalizedAddress },
      });
    }

    // EOA path: simulateContract -> writeContract -> waitForReceipt
    const { request } = await client.publicClient.simulateContract({
      address: normalizedAddress,
      abi: effectiveAbi,
      functionName: effectiveFunctionName,
      args: (params.args ?? []) as readonly unknown[],
      account: client.account,
      value: params.value,
    });

    const sentHash = await submit(() => client.walletClient!.writeContract(request), 'transaction', client);

    const receipt = await waitForReceipt(client.publicClient, sentHash);
    // The executed transaction — differs from sentHash after a speed-up.
    const hash = receipt.transactionHash;

    if (receipt.status === 'reverted') {
      throw new GIWAError({
        code: GIWAErrorCode.CONTRACT_WRITE_FAILED,
        message: 'Contract write transaction reverted.',
        details: { hash, address: normalizedAddress },
      });
    }

    return { hash, receipt };
  } catch (error) {
    // Re-throw GIWAError without wrapping
    if (error instanceof GIWAError) throw error;

    // Wrap unexpected errors
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_WRITE_FAILED,
      message: error instanceof BaseError
        ? `Contract write failed: ${error.shortMessage}`
        : 'Failed to write contract.',
      cause: error instanceof Error ? error : undefined,
      details: { address: normalizedAddress, functionName: effectiveFunctionName },
    });
  }
}
