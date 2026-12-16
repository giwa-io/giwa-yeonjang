/**
 * JSON.stringify replacer that converts BigInt values to strings.
 */
export function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}
