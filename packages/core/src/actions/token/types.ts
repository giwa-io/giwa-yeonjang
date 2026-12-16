import type { Address } from 'viem';

export interface GetTokenInfoParams {
  token: Address;
}

export interface TokenInfo {
  address: Address;
  name: string;
  symbol: string;
  decimals: number;
  totalSupply: bigint;
  formattedTotalSupply: string;
}

export interface SearchTokensParams {
  query: string;
}

export interface TokenSearchResult {
  address: Address;
  name: string;
  symbol: string;
  decimals: number;
  totalSupply: bigint;
  formattedTotalSupply: string;
  holders: number;
  transferCount?: number;
  iconUrl?: string;
}
