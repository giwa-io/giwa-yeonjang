import { canonicalizeDomain, type DojangAttesterInfo } from '@giwa-io/core';

/**
 * Human-readable printers for the `giwa dojang` read commands.
 *
 * Output follows the flat `key: value` convention used across the CLI
 * (mirrors `printSuccess` human mode in `lib/output.ts`). Boolean results are
 * printed verbatim as `true` / `false`. The balance value is shown raw
 * with a coin-type label.
 *
 * JSON output is NOT handled here — commands emit `{ ok: true, result }` via
 * `printSuccess(..., true)` for the `--json` path.
 */

/** Print the result of `dojang verify` (address verification). */
export function printVerifyResult({
  address,
  attester,
  verified,
}: {
  address: string;
  attester: string;
  verified: boolean;
}): void {
  console.log(`address: ${address}`);
  console.log(`attester: ${attester}`);
  console.log(`verified: ${verified}`);
}

/** Print the result of `dojang balance` — raw balance with a coin-type label. */
export function printBalanceResult({
  address,
  coin,
  snapshotAt,
  attester,
  balance,
}: {
  address: string;
  coin: string;
  snapshotAt: string;
  attester: string;
  balance: bigint;
}): void {
  console.log(`address: ${address}`);
  console.log(`coin: ${coin}`);
  console.log(`snapshot: ${snapshotAt}`);
  console.log(`attester: ${attester}`);
  console.log(`balance: ${balance.toString()} (raw, coinType: ${coin})`);
}

/** Print the result of `dojang code` (code-hash verification). */
export function printCodeResult({
  codeHash,
  domain,
  attester,
  verified,
}: {
  codeHash: string;
  domain: string;
  attester: string;
  verified: boolean;
}): void {
  console.log(`codeHash: ${codeHash}`);
  console.log(`domain: ${canonicalizeDomain(domain)}`);
  console.log(`attester: ${attester}`);
  console.log(`verified: ${verified}`);
}

/** Print the result of `dojang attesters`, one block per attester. */
export function printAttesters(attesters: readonly DojangAttesterInfo[]): void {
  if (attesters.length === 0) {
    console.log('No attesters registered.');
    return;
  }
  attesters.forEach((a, i) => {
    if (i > 0) console.log('');
    console.log(`name: ${a.name ?? '(unnamed — pass the id)'}`);
    console.log(`id: ${a.attesterId}`);
    console.log(`address: ${a.address ?? '(unregistered)'}`);
    console.log(`types: ${a.dojangTypes.length > 0 ? a.dojangTypes.join(', ') : '(none)'}`);
  });
}
