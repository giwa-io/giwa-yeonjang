import { isAddress, getAddress, BaseError } from 'viem';

import type { GIWAReadClient } from '../../client/types';
import type { ReadContractParams } from './types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { resolveContractParams } from './resolve-params';

/**
 * Read a value from a contract (view/pure function call).
 *
 * Supports three ABI resolution strategies (priority order):
 * 1. `signature` — human-readable function signature (e.g. "balanceOf(address) view returns (uint256)").
 *    Include `returns (...)` to get decoded results; without it the return value will be `undefined`.
 * 2. `abi` + `functionName` — standard ABI JSON with explicit function name
 * 3. `autoResolve: true` — fetch ABI from Blockscout on the fly
 *
 * When both `signature` and `abi` are provided, `signature` takes priority.
 *
 * @param client - Any GIWA client: read-only (`{ publicClient, chain }`) or signing.
 * @param params - Parameters specifying the contract, function, and arguments.
 * @returns The decoded return value (single value or array for multiple returns).
 *          Returns `undefined` if the signature has no `returns` clause.
 *
 * @throws {GIWAError} `CONTRACT_INVALID_ADDRESS` if the contract address is invalid.
 * @throws {GIWAError} `CONTRACT_CALL_FAILED` if no ABI resolution strategy is provided or the call fails.
 *
 * @example
 * ```ts
 * const balance = await readContract(client, {
 *   address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
 *   signature: 'balanceOf(address) view returns (uint256)',
 *   args: ['0x70997970C51812dc3A010C7d01b50e0d17dc79C8'],
 * });
 * ```
 */
export async function readContract(
  client: GIWAReadClient,
  params: ReadContractParams,
): Promise<unknown> {
  // 1. Validate contract address
  if (!isAddress(params.address)) {
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_INVALID_ADDRESS,
      message: 'Invalid contract address.',
      details: { field: 'address', received: params.address },
    });
  }

  const normalizedAddress = getAddress(params.address);

  // 2. Resolve ABI and function name
  const { abi: effectiveAbi, functionName: effectiveFunctionName } =
    await resolveContractParams(params, normalizedAddress, client.chain);

  // 3. Validate we have enough info to proceed
  if (effectiveAbi && !effectiveFunctionName) {
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_CALL_FAILED,
      message: 'functionName is required when using abi or autoResolve.',
      details: { address: normalizedAddress },
    });
  }
  if (!effectiveAbi || !effectiveFunctionName) {
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_CALL_FAILED,
      message: params.autoResolve
        ? `Could not auto-resolve ABI for address ${normalizedAddress}.`
        : 'ABI or function signature required. Provide signature, abi+functionName, or use autoResolve.',
      details: { address: normalizedAddress },
    });
  }

  // 4. Execute the read call
  try {
    const result = await client.publicClient.readContract({
      address: normalizedAddress,
      abi: effectiveAbi,
      functionName: effectiveFunctionName,
      args: params.args as readonly unknown[],
    });

    return result;
  } catch (error) {
    // Re-throw GIWAError without wrapping
    if (error instanceof GIWAError) throw error;

    // Wrap unexpected errors
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_CALL_FAILED,
      message: error instanceof BaseError
        ? `Contract call failed: ${error.shortMessage}`
        : 'Failed to read contract.',
      cause: error instanceof Error ? error : undefined,
      details: { address: normalizedAddress, functionName: effectiveFunctionName },
    });
  }
}
