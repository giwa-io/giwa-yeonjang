import type { Abi, Address, Chain } from 'viem';

import type { ReadContractParams } from './types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { parseSignature } from '../../utils/parse-signature';
import { resolveABI } from '../abi/resolve-abi';

/**
 * Resolve ABI and function name from contract params.
 *
 * Priority: signature > abi+functionName > autoResolve (Blockscout).
 * Returns the resolved abi and functionName, or undefined if resolution failed.
 *
 * @throws {GIWAError} `CONTRACT_INVALID_SIGNATURE` if the parsed signature is not a function type.
 */
export async function resolveContractParams(
  params: ReadContractParams,
  address: Address,
  chain?: Chain,
): Promise<{ abi: Abi | undefined; functionName: string | undefined }> {
  let effectiveAbi = params.abi;
  let effectiveFunctionName = params.functionName;

  if (params.signature) {
    effectiveAbi = parseSignature(params.signature);
    const item = effectiveAbi[0] as { type?: string; name?: string };

    if (item.type !== 'function') {
      throw new GIWAError({
        code: GIWAErrorCode.CONTRACT_INVALID_SIGNATURE,
        message: `Expected a function signature, got "${item.type}": "${params.signature}"`,
        details: { signature: params.signature, type: item.type },
      });
    }

    if (item.name) {
      effectiveFunctionName = item.name;
    }
  } else if (!effectiveAbi && params.autoResolve) {
    const resolved = await resolveABI(address, { chain });
    if (resolved) {
      effectiveAbi = resolved;
    }
  }

  return { abi: effectiveAbi, functionName: effectiveFunctionName };
}
