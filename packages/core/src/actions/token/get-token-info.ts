import { isAddress, getAddress, formatUnits, BaseError } from 'viem';

import type { GIWAReadClient } from '../../client/types';
import type { GetTokenInfoParams, TokenInfo } from './types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { erc20Abi } from '../../resources/erc20-abi';

/**
 * Fetch ERC-20 token metadata from the contract.
 *
 * Reads `name`, `symbol`, `decimals`, and `totalSupply` in parallel from the
 * given token contract address and returns a normalised {@link TokenInfo} object.
 *
 * @param client - A read-only GIWA client with RPC access.
 * @param params - Parameters containing the token contract address.
 * @returns A {@link TokenInfo} with name, symbol, decimals, and total supply.
 *
 * @throws {GIWAError} `TOKEN_INVALID_ADDRESS` if the token address is not valid.
 * @throws {GIWAError} `TOKEN_INFO_FAILED` if any contract read fails.
 *
 * @example
 * ```ts
 * const info = await getTokenInfo(client, {
 *   token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
 * });
 * console.log(`${info.name} (${info.symbol})`); // "USD Coin (USDC)"
 * ```
 */
export async function getTokenInfo(
  client: GIWAReadClient,
  params: GetTokenInfoParams,
): Promise<TokenInfo> {
  if (!isAddress(params.token)) {
    throw new GIWAError({
      code: GIWAErrorCode.TOKEN_INVALID_ADDRESS,
      message: 'Invalid token contract address.',
      details: { field: 'token', received: params.token },
    });
  }

  try {
    const normalizedToken = getAddress(params.token);

    const [name, symbol, decimals, totalSupply] = await Promise.all([
      client.publicClient.readContract({
        address: normalizedToken,
        abi: erc20Abi,
        functionName: 'name',
      }),
      client.publicClient.readContract({
        address: normalizedToken,
        abi: erc20Abi,
        functionName: 'symbol',
      }),
      client.publicClient.readContract({
        address: normalizedToken,
        abi: erc20Abi,
        functionName: 'decimals',
      }),
      client.publicClient.readContract({
        address: normalizedToken,
        abi: erc20Abi,
        functionName: 'totalSupply',
      }),
    ]);

    return {
      address: normalizedToken,
      name: name as string,
      symbol: symbol as string,
      decimals: decimals as number,
      totalSupply: totalSupply as bigint,
      formattedTotalSupply: formatUnits(totalSupply as bigint, decimals as number),
    };
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.TOKEN_INFO_FAILED,
      message: error instanceof BaseError
        ? `Token info query failed: ${error.shortMessage}`
        : 'Failed to fetch token info.',
      cause: error instanceof Error ? error : undefined,
      details: { token: params.token },
    });
  }
}
