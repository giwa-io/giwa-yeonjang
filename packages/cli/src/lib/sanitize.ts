/**
 * Sanitisers for strings that come from outside our trust boundary.
 *
 * Token `name()`/`symbol()`, contract revert reasons, and 4byte function names are
 * all chosen by whoever deployed the contract or registered the signature. When
 * such a string reaches a terminal unfiltered, its control characters are acted on
 * rather than displayed: `ESC [ 2 K` clears the current line and a carriage return
 * moves the cursor back to its start, so a crafted symbol can overwrite output the
 * CLI already printed — including a balance the user is about to act on. Redirected
 * output is affected the same way, which matters when CLI output is kept as an
 * audit trail.
 *
 * Only the human-readable output path needs this. `--json` runs values through
 * `JSON.stringify`, which escapes control characters (ESC becomes `\u001B`), so
 * they arrive inert. Sanitising there would corrupt the value a consumer parses.
 */

/**
 * Characters that a terminal acts on rather than displays.
 *
 * Three groups, each for a different reason:
 *
 * - **C0 (U+0000-U+001F), DEL (U+007F), C1 (U+0080-U+009F)** — escape sequences.
 *   C1 is included because a terminal in 8-bit mode treats U+009B as CSI, the same
 *   introducer as `ESC [`, so stripping only C0 would leave a usable channel.
 * - **Bidi marks, overrides, and isolates (U+061C, U+200E-U+200F, U+202A-U+202E,
 *   U+2066-U+2069)** — these change the order in which the text that follows renders,
 *   which is how Trojan Source attacks
 *   make a string display as something other than its bytes. An attacker-chosen
 *   token symbol could make an address or amount read backwards. Unlike C1 this
 *   works in a UTF-8 terminal, so it is the more practical of the two.
 * - **Zero-width and invisible formatting (U+200B-U+200F, U+2060-U+2064, U+FEFF)** —
 *   these let two different strings render identically, so a lookalike symbol can
 *   pass for a known one.
 */
const CONTROL_CHARS =
  /[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/** Shown in place of a stripped control character. */
const PLACEHOLDER = '�';

/**
 * Replace control characters with a visible placeholder.
 *
 * The character is shown rather than dropped so the user can tell that the value
 * itself is unusual — a symbol rendering as `USD�C` is a signal, whereas
 * silently printing `USDC` would hide that the contract is trying something.
 *
 * @example
 * ```ts
 * sanitizeForTerminal('USDC');           // 'USDC'
 * sanitizeForTerminal('USDC\u001B[2K\rX'); // 'USDC�[2K�X'
 * ```
 */
export function sanitizeForTerminal(value: string): string {
  return value.replace(CONTROL_CHARS, PLACEHOLDER);
}

/**
 * Sanitise, then truncate and pad to a fixed column width.
 *
 * Truncating before sanitising would count control characters against the width
 * budget and could cut an escape sequence in half, so the order matters here.
 *
 * @param value - Untrusted string to display.
 * @param width - Column width to fit.
 *
 * @example
 * ```ts
 * sanitizeToWidth('USDC', 10); // 'USDC      '
 * ```
 */
export function sanitizeToWidth(value: string, width: number): string {
  // A UTF-16 slice can end halfway through an emoji. Pad that slot instead.
  return sanitizeForTerminal(value).slice(0, width).replace(/[\uD800-\uDBFF]$/, '').padEnd(width);
}

/**
 * Escape control characters that `JSON.stringify` leaves as raw bytes.
 *
 * `JSON.stringify` escapes C0 (U+0000-U+001F) but passes everything above it
 * through unchanged — verified, not assumed. That leaves DEL, C1, and the bidi and
 * zero-width ranges intact in `--json` output, which is read by humans in a terminal
 * as often as by a program.
 *
 * The bidi overrides matter most here: they reorder how the text renders in a UTF-8
 * terminal, so a token symbol could make an address read backwards even though the
 * JSON itself is well-formed.
 *
 * Escaping rather than replacing keeps the JSON meaning identical: `\u009B` parses
 * back to the same character, so a consumer sees the value the chain actually
 * returned. Only the bytes a terminal would act on change.
 *
 * @example
 * ```ts
 * escapeJsonControlChars('{"v":"a\u009Bb"}'); // '{"v":"a\\u009bb"}'
 * ```
 */
export function escapeJsonControlChars(json: string): string {
  return json.replace(
    /[\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}
