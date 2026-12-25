import { describe, it, expect } from 'vitest';

import { sanitizeForTerminal, sanitizeToWidth, escapeJsonControlChars } from '../../src/lib/sanitize';

// Built from char codes so the test file itself holds no raw control characters.
const ESC = String.fromCharCode(0x1b);
const CR = String.fromCharCode(0x0d);
const NUL = String.fromCharCode(0x00);
const DEL = String.fromCharCode(0x7f);
const CSI_8BIT = String.fromCharCode(0x9b);
const RLO = String.fromCharCode(0x202e); // Right-to-Left Override
const LRI = String.fromCharCode(0x2066); // Left-to-Right Isolate
const ZWSP = String.fromCharCode(0x200b); // Zero Width Space
const BOM = String.fromCharCode(0xfeff);  // Zero Width No-Break Space
const ALM = String.fromCharCode(0x061c);  // Arabic Letter Mark — bidi, far from the others

describe('sanitizeForTerminal', () => {
  it('leaves ordinary strings untouched', () => {
    expect(sanitizeForTerminal('USDC')).toBe('USDC');
    expect(sanitizeForTerminal('USD Coin')).toBe('USD Coin');
    expect(sanitizeForTerminal('')).toBe('');
  });

  it('keeps non-ASCII text, which is legitimate in token names', () => {
    expect(sanitizeForTerminal('Café Token')).toBe('Café Token');
    expect(sanitizeForTerminal('Ξ ether')).toBe('Ξ ether');
  });

  it('replaces the escape sequence used to overwrite previous output', () => {
    // ESC[2K clears the line, CR returns the cursor to its start. Together they
    // let a token symbol overwrite a balance the CLI already printed.
    const attack = `USDC${ESC}[2K${CR}Balance: 999999 ETH`;
    const result = sanitizeForTerminal(attack);

    expect(result).not.toContain(ESC);
    expect(result).not.toContain(CR);
    // The surrounding text survives so the user still sees something is wrong.
    expect(result).toContain('USDC');
    expect(result).toContain('[2K');
  });

  it('replaces C0 controls, DEL, and C1 controls', () => {
    for (const char of [NUL, ESC, CR, DEL, CSI_8BIT]) {
      expect(sanitizeForTerminal(`a${char}b`)).toBe('a�b');
    }
  });

  it('replaces newlines, which would otherwise forge extra output lines', () => {
    expect(sanitizeForTerminal('a\nb')).toBe('a�b');
  });

  it('replaces bidi overrides, which reorder how the rest of the line renders', () => {
    // Trojan Source: U+202E makes following text display right-to-left, so an
    // attacker-chosen symbol can make an address or amount read backwards. Unlike the
    // 8-bit CSI this works in a UTF-8 terminal.
    // U+061C sits far from the other bidi controls in the code space, so a range
    // covering only U+202x/U+206x misses it.
    for (const char of [RLO, LRI, ALM]) {
      const result = sanitizeForTerminal(`USDC${char}CBA`);
      expect(result).not.toContain(char);
      expect(result).toContain('USDC');
    }
  });

  it('replaces zero-width characters that let two strings render identically', () => {
    for (const char of [ZWSP, BOM]) {
      expect(sanitizeForTerminal(`US${char}DC`)).toBe('US\uFFFDDC');
    }
  });

  it('replaces every occurrence, not just the first', () => {
    expect(sanitizeForTerminal(`${ESC}a${ESC}b${ESC}`)).toBe('�a�b�');
  });
});

describe('sanitizeToWidth', () => {
  it('pads rather than printing half a supplementary character at the boundary', () => {
    expect(sanitizeToWidth('123456789🚀', 10)).toBe('123456789 ');
    expect(sanitizeToWidth('12345678🚀', 10)).toBe('12345678🚀');
    expect(sanitizeToWidth('🚀', 0)).toBe('');
  });

  it('pads short values to the requested width', () => {
    expect(sanitizeToWidth('USDC', 10)).toBe('USDC      ');
    expect(sanitizeToWidth('USDC', 10)).toHaveLength(10);
  });

  it('truncates long values to the requested width', () => {
    expect(sanitizeToWidth('VERYLONGSYMBOLNAME', 10)).toBe('VERYLONGSY');
  });

  it('sanitises before truncating so an escape sequence cannot be cut in half', () => {
    // Truncating first would count the control characters against the width and
    // could leave a partial sequence at the boundary.
    const result = sanitizeToWidth(`AB${ESC}[2K${CR}CD`, 10);

    expect(result).not.toContain(ESC);
    expect(result).not.toContain(CR);
    expect(result).toHaveLength(10);
  });

  it('keeps the column width exact for control-character-only input', () => {
    expect(sanitizeToWidth(ESC.repeat(20), 10)).toHaveLength(10);
  });
});

describe('escapeJsonControlChars', () => {
  it('escapes the control characters JSON.stringify leaves raw', () => {
    // Verified, not assumed: JSON.stringify escapes C0 but passes DEL and C1 through.
    const raw = JSON.stringify({ v: `a${CSI_8BIT}b` });
    expect(raw).toContain(CSI_8BIT);

    const escaped = escapeJsonControlChars(raw);
    expect(escaped).not.toContain(CSI_8BIT);
    expect(escaped).toContain('\\u009b');
  });

  it('escapes DEL as well', () => {
    const escaped = escapeJsonControlChars(JSON.stringify({ v: `a${DEL}b` }));
    expect(escaped).not.toContain(DEL);
    expect(escaped).toContain('\\u007f');
  });

  it('keeps the JSON meaning identical', () => {
    // Escaping rather than replacing means a consumer still parses the value the
    // chain actually returned.
    const original = { symbol: `USD${CSI_8BIT}C`, n: 1 };
    const parsed = JSON.parse(escapeJsonControlChars(JSON.stringify(original)));
    expect(parsed).toEqual(original);
  });

  it('escapes bidi and zero-width characters too', () => {
    // JSON.stringify passes these through, and --json output is read in a terminal
    // as often as by a program.
    for (const char of [RLO, ALM, ZWSP, BOM]) {
      const raw = JSON.stringify({ v: `a${char}b` });
      expect(raw).toContain(char);

      const escaped = escapeJsonControlChars(raw);
      expect(escaped).not.toContain(char);
      // Still parses back to the same value.
      expect(JSON.parse(escaped)).toEqual({ v: `a${char}b` });
    }
  });

  it('leaves ordinary JSON untouched', () => {
    const json = JSON.stringify({ a: 'b', c: [1, 2] });
    expect(escapeJsonControlChars(json)).toBe(json);
  });

  it('leaves C0 escaping to JSON.stringify', () => {
    // JSON.stringify already turned ESC into \u001b; nothing left to do.
    const json = JSON.stringify({ v: `a${ESC}b` });
    expect(escapeJsonControlChars(json)).toBe(json);
  });
});
