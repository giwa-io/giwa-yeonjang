import type { Abi } from 'viem';
import { parseAbiItem } from 'viem';

import { GIWAError } from '../errors/giwa-error';
import { GIWAErrorCode } from '../errors/types';

/** ABI keyword prefixes that should NOT get "function " prepended. */
const KEYWORD_PREFIXES = /^(function|event|error|constructor|fallback|receive|struct)[\s(]/;

/**
 * Parse a human-readable function signature into a single-item Abi array.
 *
 * Supports both shorthand (e.g. "balanceOf(address)") and full-form
 * (e.g. "function balanceOf(address) view returns (uint256)") signatures.
 *
 * Shorthand signatures that match `\w+\(` are automatically prefixed
 * with "function " before parsing.
 *
 * @param signature - The human-readable function/event signature string.
 * @returns A single-item Abi array containing the parsed ABI item.
 *
 * @throws {GIWAError} `CONTRACT_INVALID_SIGNATURE` if the signature cannot be parsed.
 *
 * @example
 * ```ts
 * const abi = parseSignature('balanceOf(address)');
 * // => [{ type: 'function', name: 'balanceOf', inputs: [{ type: 'address' }], ... }]
 * ```
 */
export function parseSignature(signature: string): Abi {
  const trimmed = signature.trim();

  if (!trimmed) {
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_INVALID_SIGNATURE,
      message: `Invalid function signature: "${signature}"`,
      details: { signature },
    });
  }

  // Normalize: if no keyword prefix and matches `word(`, prepend "function "
  let normalized = trimmed;
  if (!KEYWORD_PREFIXES.test(trimmed) && /^\w+\(/.test(trimmed)) {
    normalized = `function ${trimmed}`;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- viem's parseAbiItem
    // uses complex branded template literal types that cannot be satisfied at runtime
    // with dynamic strings; the try/catch handles invalid inputs gracefully.
    const item = parseAbiItem(normalized as any);
    return [item] as unknown as Abi;
  } catch (cause) {
    throw new GIWAError({
      code: GIWAErrorCode.CONTRACT_INVALID_SIGNATURE,
      message: `Invalid function signature: "${signature}"`,
      cause: cause instanceof Error ? cause : undefined,
      details: { signature },
    });
  }
}
