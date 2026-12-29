import type { Command } from 'commander';
import { GIWAError } from '@giwa-io/core';
import { bigintReplacer } from './json';
import { escapeJsonControlChars, sanitizeForTerminal } from './sanitize';

/** Commander handles argument errors before the action and its error wrapper run. */
export function configureParseErrors(command: Command): void {
  const { writeErr } = command.configureOutput();
  command.configureOutput({
    // Missing subcommands trigger implicit help on stderr, bypassing outputError.
    // Explicit --help goes through writeOut instead.
    writeErr(message) {
      if (command.optsWithGlobals().json) printError(new Error('error: missing subcommand'), true);
      else writeErr?.(message);
    },
    outputError(message, write) {
      if (command.optsWithGlobals().json) printError(new Error(message.trimEnd()), true);
      else write(message);
    },
  });
  // addCommand accepts independently constructed commands with their own output settings.
  for (const child of command.commands) configureParseErrors(child);
}

/**
 * Serialise a value as the CLI's `--json` payload and write it to stdout.
 *
 * Use this instead of calling `console.log(JSON.stringify(...))` directly: it keeps
 * bigint handling and control-character escaping in one place, so a new command
 * cannot miss either.
 *
 * @param payload - Value to serialise.
 * @param indent - Spaces per level for `--pretty`; omit for a single line.
 *
 * @example
 * ```ts
 * printJson({ ok: true, result });
 * printJson({ ok: true, result }, 2); // --pretty
 * ```
 */
export function printJson(payload: unknown, indent?: number): void {
  console.log(escapeJsonControlChars(JSON.stringify(payload, bigintReplacer, indent)));
}

/**
 * Print a success result to stdout.
 *
 * In JSON mode, outputs `{ ok: true, result }`.
 * In human mode, prints one `key: value` line per entry.
 *
 * Values can carry text chosen by a contract (a token symbol, a revert string), so
 * both branches neutralise control characters — the human branch by replacing them,
 * the JSON branch by escaping the ones `JSON.stringify` leaves raw.
 *
 * @example
 * ```ts
 * printSuccess({ address: '0x...' }, true);
 * // stdout: {"ok":true,"result":{"address":"0x..."}}
 * ```
 */
export function printSuccess(result: Record<string, unknown>, json: boolean): void {
  if (json) {
    printJson({ ok: true, result });
  } else {
    for (const [key, value] of Object.entries(result)) {
      console.log(`${key}: ${sanitizeForTerminal(String(value))}`);
    }
  }
}

/**
 * Print an error to stdout (JSON mode) or stderr (human mode).
 *
 * GIWAError instances use their `.toJSON()` representation.
 * Other errors are wrapped with code `CLI_UNKNOWN_ERROR`.
 *
 * Error messages can quote contract-supplied text, so the same neutralisation
 * applies here as in {@link printSuccess}.
 *
 * @example
 * ```ts
 * printError(new GIWAError({ code: 'TRANSFER_FAILED', message: 'tx reverted' }), true);
 * // stdout: {"ok":false,"error":{"code":"TRANSFER_FAILED","message":"tx reverted"}}
 * ```
 */
export function printError(error: unknown, json: boolean): void {
  const formatted =
    error instanceof GIWAError
      ? error.toJSON()
      : { code: 'CLI_UNKNOWN_ERROR', message: error instanceof Error ? error.message : String(error) };

  if (json) {
    printJson({ ok: false, error: formatted });
  } else {
    console.error(`Error [${formatted.code}]: ${sanitizeForTerminal(formatted.message)}`);
  }
}
