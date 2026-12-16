/**
 * An error and its causes, outermost first — and whether the walk was cut short.
 * Stops at a cycle (an error that is its own cause, directly or not — a wallet
 * or provider can build one) and after `max` links, so walking a cause chain
 * always ends. A caller that decides something from the chain should treat a
 * cut-short walk as "could not tell".
 */
export function walkCauses(error: unknown, max = 1000): { errors: unknown[]; truncated: boolean } {
  const errors: unknown[] = [];
  const seen = new Set<unknown>();
  let e: unknown = error;
  for (; e && !seen.has(e) && errors.length < max; e = (e as { cause?: unknown }).cause) {
    seen.add(e);
    errors.push(e);
  }
  return { errors, truncated: Boolean(e) && !seen.has(e) };
}

/** {@link walkCauses}' errors alone. */
export function causeChain(error: unknown, max?: number): unknown[] {
  return walkCauses(error, max).errors;
}
