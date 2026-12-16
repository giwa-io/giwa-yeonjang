import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { sep } from 'node:path';

/**
 * Replace the user's home directory prefix with `~`.
 *
 * Errors from this module name the path the user asked for, which is what makes
 * them actionable. But that path is often under the home directory, so the raw
 * string carries the OS account name — and CLI errors get pasted into issues and
 * logs. Abbreviating keeps the filename (the part the user needs to fix) while
 * dropping the account name.
 *
 * The separator check matters: a bare `startsWith` also matches siblings that share
 * the prefix, turning `/Users/alice-backup/key.txt` into `~-backup/key.txt` and
 * pointing the user at a path that does not exist.
 */
function abbreviateHome(path: string): string {
  const home = homedir();
  if (!home) return path;
  if (path === home) return '~';
  return path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

/**
 * If `val` starts with `@`, read the rest as a file path and return its trimmed content.
 * Otherwise return `val` unchanged.
 *
 * Paths in thrown errors are abbreviated with `~` so the OS account name does not
 * travel with the message.
 *
 * @example
 * ```ts
 * fileCoerce('@/tmp/key.txt') // reads /tmp/key.txt
 * fileCoerce('0xabc')         // returns '0xabc'
 * ```
 */
export function fileCoerce(val: string): string {
  if (val.startsWith('@')) {
    const path = val.slice(1);
    let content: string;
    try {
      content = readFileSync(path, 'utf8').trim();
    } catch (cause) {
      // Node's own message embeds the absolute path; rebuild it abbreviated.
      const reason = (cause as NodeJS.ErrnoException).code ?? 'read failed';
      throw new Error(`Could not read ${abbreviateHome(path)} (${reason})`, { cause });
    }
    if (!content) throw new Error(`File is empty: ${abbreviateHome(path)}`);
    return content;
  }
  return val;
}

/**
 * Resolve a CLI option from a flag value or environment variable.
 *
 * Returns the flag if truthy, otherwise falls back to the env var.
 * Empty strings are treated as unset.
 * Values starting with `@` are read from the referenced file.
 *
 * @example
 * ```ts
 * const key = resolveOption(opts.key, 'GIWA_PRIVATE_KEY');
 * // --key @key.txt  → reads key.txt content
 * ```
 */
export function resolveOption(flag: string | undefined, envKey: string): string | undefined {
  if (flag) return fileCoerce(flag);
  return process.env[envKey] || undefined;
}
