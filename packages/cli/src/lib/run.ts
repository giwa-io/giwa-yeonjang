import { printError } from './output';

/**
 * Wrap a CLI action with error handling.
 *
 * On success, the action runs normally. On failure, the error is
 * printed via {@link printError} and the process exits with code 1.
 *
 * @example
 * ```ts
 * await runAction(async () => {
 *   const account = createLocalAccount({ privateKey });
 *   printSuccess({ address: account.address }, json);
 * }, { json });
 * ```
 */
export async function runAction(
  fn: () => Promise<void>,
  opts: { json: boolean; pretty?: boolean },
): Promise<void> {
  try {
    await fn();
  } catch (error) {
    printError(error, opts.json, opts.pretty ? 2 : undefined);
    process.exit(1);
  }
}
