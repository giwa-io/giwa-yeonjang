import { isAddress, getAddress, formatUnits, BaseError } from 'viem';

import type { GIWAReadClient } from '../../client/types';
import type { GetTokenBalanceParams, TokenBalanceResult } from './types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { erc20Abi } from '../../resources/erc20-abi';

/**
 * Fetch the ERC-20 token balance for an account.
 *
 * Reads `balanceOf`, `decimals`, and `symbol` from the token contract in
 * parallel, then returns both the raw balance and a human-readable formatted
 * string with the correct decimal precision.
 *
 * @param client - A read-only GIWA client with RPC access.
 * @param params - Parameters containing the token contract address and holder address.
 * @returns A {@link TokenBalanceResult} with balance, formatted string, decimals, and symbol.
 *
 * @throws {GIWAError} `TOKEN_INVALID_ADDRESS` if the token address is not valid.
 * @throws {GIWAError} `BALANCE_INVALID_ADDRESS` if the holder address is not valid.
 * @throws {GIWAError} `BALANCE_FAILED` if any contract read fails.
 *
 * @example
 * ```ts
 * const result = await getTokenBalance(client, {
 *   token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
 *   address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
 * });
 * console.log(`${result.formatted} ${result.symbol}`); // "1000 USDC"
 * ```
 */
export async function getTokenBalance(
  client: GIWAReadClient,
  params: GetTokenBalanceParams,
): Promise<TokenBalanceResult> {
  if (!isAddress(params.token)) {
    throw new GIWAError({
      code: GIWAErrorCode.TOKEN_INVALID_ADDRESS,
      message: 'Invalid token contract address.',
      details: { field: 'token', received: params.token },
    });
  }

  if (!isAddress(params.address)) {
    throw new GIWAError({
      code: GIWAErrorCode.BALANCE_INVALID_ADDRESS,
      message: 'Invalid holder address.',
      details: { field: 'address', received: params.address },
    });
  }

  try {
    const normalizedToken = getAddress(params.token);
    const normalizedAddress = getAddress(params.address);

    const [balance, decimals, symbol] = await Promise.all([
      client.publicClient.readContract({
        address: normalizedToken,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [normalizedAddress],
      }),
      client.publicClient.readContract({
        address: normalizedToken,
        abi: erc20Abi,
        functionName: 'decimals',
      }),
      client.publicClient.readContract({
        address: normalizedToken,
        abi: erc20Abi,
        functionName: 'symbol',
      }),
    ]);

    return {
      address: normalizedAddress,
      token: normalizedToken,
      balance: balance as bigint,
      formatted: formatUnits(balance as bigint, decimals as number),
      decimals: decimals as number,
      symbol: symbol as string,
    };
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.BALANCE_FAILED,
      message: error instanceof BaseError
        ? `Token balance query failed: ${error.shortMessage}`
        : 'Failed to fetch token balance.',
      cause: error instanceof Error ? error : undefined,
      details: { token: params.token, address: params.address },
    });
  }
}
