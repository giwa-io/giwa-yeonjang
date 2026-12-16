import type { Address, Chain } from 'viem';
import { giwaSepolia } from 'viem/chains';
import { addresses as dojangAddresses } from '@giwa-io/dojang-contracts';

export interface DojangAddresses {
  dojangScroll: Address;
  attestationIndexer: Address;
  schemaBook: Address;
  dojangAttesterBook: Address;
  /**
   * EAS schema resolvers, one per Dojang type. Each keeps its own allowlist of
   * attester addresses — which is how an attester is limited to certain types.
   */
  resolvers: {
    address: Address;
    balance: Address;
    balanceRoot: Address;
    verifyCode: Address;
  };
}

type DojangRawAddresses = (typeof dojangAddresses)[keyof typeof dojangAddresses];

function mapAddresses(raw: DojangRawAddresses): DojangAddresses {
  return {
    dojangScroll: raw.DojangScroll as Address,
    attestationIndexer: raw.AttestationIndexer as Address,
    schemaBook: raw.SchemaBook as Address,
    dojangAttesterBook: raw.DojangAttesterBook as Address,
    resolvers: {
      address: raw.AddressDojangResolver as Address,
      balance: raw.BalanceDojangResolver as Address,
      balanceRoot: raw.BalanceRootDojangResolver as Address,
      verifyCode: raw.VerifyCodeDojangResolver as Address,
    },
  };
}

const GIWA_SEPOLIA_KEY = '91342' as const;
const rawSepolia = dojangAddresses[GIWA_SEPOLIA_KEY];
if (!rawSepolia) {
  throw new Error(
    `Dojang addresses missing for chain ${GIWA_SEPOLIA_KEY} — @giwa-io/dojang-contracts may have changed keys`,
  );
}

const DOJANG_ADDRESSES: Record<number, DojangAddresses> = {
  [giwaSepolia.id]: mapAddresses(rawSepolia),
};

/**
 * Returns the Dojang contract addresses for the given chain.
 * Returns undefined for chains without known Dojang deployment.
 */
export function getDojangAddresses(chain: Chain): DojangAddresses | undefined {
  return DOJANG_ADDRESSES[chain.id];
}
