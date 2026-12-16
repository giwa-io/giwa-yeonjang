import { createInterface } from 'node:readline';

/**
 * Prompt the user for a yes/no confirmation on stdin.
 *
 * Reads exactly one line of input and resolves:
 * - `true`  only when the (trimmed, lower-cased) answer is `y` or `yes`.
 * - `false` for `n`, an empty line, any other input, or end of input (Ctrl+D,
 *   or stdin closed or empty) before an answer.
 *
 * The readline interface is always closed after the single line is read, so no
 * dangling handle keeps the process alive.
 *
 * The caller is responsible for SKIPPING this prompt when it must not block:
 * - `--yes` flag set → caller proceeds without prompting.
 * - `--json` mode → caller executes without prompting (agent-friendly).
 *
 * @param question - The question to display (a trailing space is appended).
 * @returns `true` if the user confirmed (`y`/`yes`, case-insensitive), else `false`.
 *
 * @example
 * ```ts
 * if (await confirmPrompt('Proceed? (y/n)')) {
 *   // send the transaction
 * }
 * ```
 */
export async function confirmPrompt(question: string): Promise<boolean> {
  // Input that already ended (a second prompt after the pipe closed) never emits
  // another 'end', so a new interface would never close — decline instead.
  if (process.stdin.readableEnded || process.stdin.destroyed) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise<string | null>((resolve) => {
      // At end of input readline closes without ever calling the question
      // callback. Without this the promise never settles: the command skips its
      // "Aborted." path and Node exits 13 on the unsettled top-level await.
      rl.once('close', () => resolve(null));
      rl.question(`${question} `, (a) => resolve(a));
    });
    if (answer === null) return false;
    const normalized = answer.trim().toLowerCase();
    return normalized === 'y' || normalized === 'yes';
  } finally {
    rl.close();
  }
}
