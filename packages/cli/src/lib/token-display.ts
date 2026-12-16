import type { TokenSearchResult } from '@giwa-io/core';

import { sanitizeToWidth } from './sanitize';

export function printTokenTable(tokens: TokenSearchResult[]): void {
  console.log(`\nFound ${tokens.length} tokens:\n`);
  console.log(' #  Symbol     Name                 Address                                    Holders');
  tokens.forEach((t, i) => {
    const num = String(i + 1).padStart(2);
    // symbol/name come from the token contract via the explorer, so they are
    // sanitised before being fitted to the column — a control character would
    // otherwise break the table alignment it is padded into.
    const sym = sanitizeToWidth(t.symbol, 10);
    const name = sanitizeToWidth(t.name, 20);
    const holders = String(t.holders).padStart(10);
    console.log(`${num}  ${sym} ${name} ${t.address}  ${holders}`);
  });
  console.log(`\nUse the token address for exact lookup.`);
}
