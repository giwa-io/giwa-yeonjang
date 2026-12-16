import type { Address } from 'viem';

export interface GetBalanceParams {
  address: Address;
}

export interface BalanceResult {
  address: Address;
  balance: bigint;
  formatted: string;
}

export interface GetTokenBalanceParams {
  token: Address;
  address: Address;
}

export interface TokenBalanceResult {
  address: Address;
  token: Address;
  balance: bigint;
  formatted: string;
  decimals: number;
  symbol: string;
}
