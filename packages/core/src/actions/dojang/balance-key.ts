import { encodeAbiParameters, keccak256 } from 'viem';
import type { Hex } from 'viem';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { resolveCoinType } from './coin-type';

/**
 * Index key shared by Balance and BalanceRoot resolvers:
 * keccak256(abi.encode(uint256 coinType, uint64 snapshotAt)).
 * Pass this as listAttestations' key; omitting key queries only the zero bucket.
 */
export function getBalanceAttestationKey(coinType: bigint | string, snapshotAt: bigint): Hex {
  const coin = resolveCoinType(coinType);
  if (coin < 0n || coin >= 1n << 256n || snapshotAt < 0n || snapshotAt >= 1n << 64n) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_INVALID_PARAMS,
      message: 'Balance index key requires a uint256 coinType and uint64 snapshotAt.',
    });
  }
  return keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint64' }], [coin, snapshotAt]));
}
