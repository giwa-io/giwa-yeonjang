import { Command } from 'commander';
import {
  isVerifiedAddress,
  getVerifiedBalance,
  isVerifiedCode,
  listDojangAttesters,
  DOJANG_ATTESTER_NAMES,
  createLocalAccount,
  createGIWAClient,
  attestVerifiedAddress,
  attestVerifiedBalance,
  attestVerifiedCode,
} from '@giwa-io/core';

import { createReadOnlyClient } from '../lib/client';
import { PRECONF_OPTION_DESCRIPTION, resolveNetwork } from '../lib/network';
import { reportInclusion } from '../lib/inclusion';
import { resolveOption, fileCoerce } from '../lib/env';
import { printSuccess } from '../lib/output';
import { runAction } from '../lib/run';
import { confirmPrompt } from '../lib/confirm';
import {
  ATTESTER_OPTION_DESCRIPTION,
  resolveAttesterId,
  resolveCoinType,
  parseBytes32,
  parseUint,
} from '../lib/dojang-resolve';
import {
  printVerifyResult,
  printBalanceResult,
  printCodeResult,
  printAttesters,
} from '../lib/dojang-display';
import { printJson } from '../lib/output';

export const dojangCommand = new Command('dojang').description('Dojang attestation operations');

// ── giwa dojang verify <address> ────────────────────────────────
dojangCommand
  .command('verify <address>')
  .description('Check whether an address is verified by an attester')
  .requiredOption('--attester <id>', ATTESTER_OPTION_DESCRIPTION)
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .addHelpText(
    'after',
    `
Examples:
  $ giwa dojang verify 0x568C... --attester upbit
  $ giwa --json dojang verify 0x568C... --attester upbit
  $ giwa dojang verify 0x568C... --attester 0xabc...  # raw bytes32 attester id`,
  )
  .action(async function (
    this: Command,
    address: string,
    opts: { attester: string; rpc?: string; preconf?: boolean },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = createReadOnlyClient(rpcUrl, chain);
      const attesterId = resolveAttesterId(opts.attester);

      const verified = await isVerifiedAddress(client, {
        address: address as `0x${string}`,
        attesterId,
      });

      if (json) {
        printSuccess({ address, attester: attesterId, verified }, true);
      } else {
        printVerifyResult({ address, attester: attesterId, verified });
      }
    }, { json });
  });

// ── giwa dojang balance <address> ───────────────────────────────
dojangCommand
  .command('balance <address>')
  .description('Get the verified balance for an address at a snapshot')
  .requiredOption('--coin <ticker>', 'Coin ticker (e.g. ETH) or raw uint256 coinType')
  .requiredOption('--snapshot <timestamp>', 'Unix timestamp (uint64) of the balance snapshot')
  .requiredOption('--attester <id>', ATTESTER_OPTION_DESCRIPTION)
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .addHelpText(
    'after',
    `
Examples:
  $ giwa dojang balance 0x568C... --coin ETH --snapshot 1700000000 --attester upbit
  $ giwa --json dojang balance 0x568C... --coin ETH --snapshot 1700000000 --attester upbit
  $ giwa dojang balance 0x568C... --coin 12345 --snapshot 1700000000 --attester upbit  # raw coinType`,
  )
  .action(async function (
    this: Command,
    address: string,
    opts: { coin: string; snapshot: string; attester: string; rpc?: string; preconf?: boolean },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = createReadOnlyClient(rpcUrl, chain);
      const attesterId = resolveAttesterId(opts.attester);

      // Pass the coin through to the SDK: an all-digit value is a raw uint256
      // coinType; otherwise it is a ticker string the SDK auto-encodes via toCoinType.
      const coinType: bigint | string = resolveCoinType(opts.coin);
      const snapshotAt = parseUint(opts.snapshot, '--snapshot');

      const balance = await getVerifiedBalance(client, {
        address: address as `0x${string}`,
        coinType,
        snapshotAt,
        attesterId,
      });

      if (json) {
        // Include `coin` and `unit: raw` so agents (the --json audience) can
        // interpret `balance` without the human-only "(raw, coinType: …)" label.
        printSuccess(
          {
            address,
            coin: opts.coin,
            unit: 'raw',
            snapshotAt: snapshotAt.toString(),
            attester: attesterId,
            balance,
          },
          true,
        );
      } else {
        printBalanceResult({
          address,
          coin: opts.coin,
          snapshotAt: snapshotAt.toString(),
          attester: attesterId,
          balance,
        });
      }
    }, { json });
  });

// ── giwa dojang attesters ──────────────────────────────────────────────────
dojangCommand
  .command('attesters')
  .description('List registered Dojang attesters, their current address, and Dojang types')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .addHelpText(
    'after',
    `
Only ${Object.keys(DOJANG_ATTESTER_NAMES).join(' and ')} have published names; pass any other attester to
--attester as the raw bytes32 id shown here.

Examples:
  $ giwa dojang attesters
  $ giwa --json dojang attesters`,
  )
  .action(async function (this: Command, opts: { rpc?: string; preconf?: boolean }) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const attesters = await listDojangAttesters(createReadOnlyClient(rpcUrl, chain));
      if (json) {
        printJson({ ok: true, result: attesters });
      } else {
        printAttesters(attesters);
      }
    }, { json });
  });

// ── giwa dojang code ────────────────────────────────────────────
dojangCommand
  .command('code')
  .description('Check whether a code hash is verified for a domain by an attester')
  .requiredOption('--hash <bytes32>', 'Code hash (bytes32 hex)')
  .requiredOption('--domain <domain>', 'Domain string (canonicalized by SDK)')
  .requiredOption('--attester <id>', ATTESTER_OPTION_DESCRIPTION)
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .addHelpText(
    'after',
    `
Examples:
  $ giwa dojang code --hash 0xabc... --domain example.com --attester upbit
  $ giwa --json dojang code --hash 0xabc... --domain example.com --attester upbit`,
  )
  .action(async function (
    this: Command,
    opts: { hash: string; domain: string; attester: string; rpc?: string; preconf?: boolean },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = createReadOnlyClient(rpcUrl, chain);
      const attesterId = resolveAttesterId(opts.attester);

      const verified = await isVerifiedCode(client, {
        codeHash: opts.hash as `0x${string}`,
        domain: opts.domain,
        attesterId,
      });

      if (json) {
        printSuccess(
          { codeHash: opts.hash, domain: opts.domain, attester: attesterId, verified },
          true,
        );
      } else {
        printCodeResult({
          codeHash: opts.hash,
          domain: opts.domain,
          attester: attesterId,
          verified,
        });
      }
    }, { json });
  });

// ── giwa dojang attest ──────────────────────────────────────────
// Write command group: signs and sends an on-chain EAS attestation.

/**
 * Build an EOA write client from a private key.
 *
 * Mirrors transfer.ts/contract.ts: the private key comes from `--key` or
 * `GIWA_PRIVATE_KEY` (resolveOption also supports `--key @file` to avoid leaking
 * the key in shell history), and must be a 0x-prefixed 66-char (32-byte) hex
 * string. RPC URL falls back to `GIWA_RPC_URL`.
 */
function resolveWriteClient(opts: { key?: string; rpc?: string; preconf?: boolean }) {
  const privateKey = resolveOption(opts.key, 'GIWA_PRIVATE_KEY');
  if (!privateKey) {
    throw new Error('Private key required. Use --key, --key @file, or set GIWA_PRIVATE_KEY.');
  }
  if (!privateKey.startsWith('0x') || privateKey.length !== 66) {
    throw new Error('Invalid private key format: must start with 0x and be 66 characters (32 bytes).');
  }
  const { rpcUrl, chain } = resolveNetwork(opts);
  const account = createLocalAccount({ privateKey: privateKey as `0x${string}` });
  return createGIWAClient({ account, rpcUrl, chain });
}

/**
 * Confirmation gate for write commands.
 *
 * - `--json` mode or `--yes` flag → proceed without prompting.
 * - Otherwise print the tx summary and prompt `Proceed? (y/n)`.
 */
async function confirmOrSkip(
  summary: Record<string, string>,
  opts: { yes?: boolean },
  json: boolean,
): Promise<boolean> {
  if (json || opts.yes) return true; // --json or --yes skip the prompt
  console.log('Transaction summary:');
  for (const [k, v] of Object.entries(summary)) console.log(`  ${k}: ${v}`);
  return confirmPrompt('Proceed? (y/n)');
}

/**
 * Parse the `--proofs` value into a validated bytes32[] array.
 *
 * Accepts either a comma-separated list of bytes32 hex strings, or `@file.json`
 * pointing at a JSON array of hex strings (resolved via `fileCoerce`). Each entry
 * is trimmed and validated against the bytes32 hex shape via `parseBytes32`.
 *
 * @throws Error on malformed JSON, a non-array JSON value, or any non-bytes32 entry.
 */
function parseProofs(raw: string): `0x${string}`[] {
  const resolved = fileCoerce(raw).trim();
  let parts: string[];
  if (resolved.startsWith('[')) {
    // A '['-prefixed value is a JSON array of hex strings. A successful parse of
    // such input is always an array; malformed JSON is reported below. Individual
    // entries are validated by parseBytes32 (so e.g. numeric entries are rejected).
    try {
      parts = JSON.parse(resolved) as string[];
    } catch {
      throw new Error('Invalid --proofs JSON: expected a JSON array of bytes32 hex strings.');
    }
  } else {
    parts = resolved.split(',');
  }
  return parts.map((entry) => parseBytes32(String(entry), 'proof entry'));
}

const attestCommand = new Command('attest').description(
  'Issue dojang attestations (signs and sends a tx)',
);

// ── giwa dojang attest address <recipient> ────────────────────────
attestCommand
  .command('address <recipient>')
  .description('Issue an address-verification attestation')
  .requiredOption(
    '--attester <id>',
    `${ATTESTER_OPTION_DESCRIPTION} — must be registered to the signing account`,
  )
  .option('--key <hex>', 'Signer private key (hex, @file path, or set GIWA_PRIVATE_KEY)')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .option('--yes', 'Skip the confirmation prompt')
  .option('--expiration <seconds>', 'Expiration time in unix seconds (0 = none)')
  .option('--no-revocable', 'Issue a non-revocable attestation')
  .addHelpText(
    'after',
    `
Use @file path for --key (or GIWA_PRIVATE_KEY env) to avoid exposing the key in shell history.

Examples:
  $ giwa dojang attest address 0x568C... --attester upbit --key 0xabc...
  $ giwa dojang attest address 0x568C... --attester upbit --key @key.txt --yes
  $ giwa --json dojang attest address 0x568C... --attester upbit --key @key.txt`,
  )
  .action(async function (
    this: Command,
    recipient: string,
    opts: {
      attester: string;
      key?: string;
      rpc?: string; preconf?: boolean;
      yes?: boolean;
      expiration?: string;
      revocable?: boolean;
    },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const attesterId = resolveAttesterId(opts.attester);
      const client = resolveWriteClient(opts);

      const proceed = await confirmOrSkip(
        { type: 'address', recipient, chain: client.chain.name, attester: attesterId, signer: client.address },
        opts,
        json,
      );
      if (!proceed) {
        console.log('Aborted.');
        return;
      }

      // EAS records the signer as the attester: the SDK checks `attesterId` is
      // registered to the signer before sending, or a lookup with it would not
      // find the attestation.
      const result = await attestVerifiedAddress(client, {
        address: recipient as `0x${string}`,
        attesterId,
        expirationTime: opts.expiration ? parseUint(opts.expiration, '--expiration') : undefined,
        revocable: opts.revocable,
      });

      printSuccess(
        {
          type: 'address',
          recipient,
          hash: result.hash,
          status: result.receipt.status,
          inclusion: await reportInclusion(client, result.receipt),
        },
        json,
      );
    }, { json });
  });

// ── giwa dojang attest code ───────────────────────────────────────
attestCommand
  .command('code')
  .description('Issue a code-verification attestation')
  .requiredOption('--hash <bytes32>', 'Code hash (bytes32 hex)')
  .requiredOption('--domain <domain>', 'Domain string (canonicalized by SDK)')
  .requiredOption(
    '--attester <id>',
    `${ATTESTER_OPTION_DESCRIPTION} — must be registered to the signing account`,
  )
  .option('--recipient <addr>', 'Attestation recipient (defaults to signer address)')
  .option('--key <hex>', 'Signer private key (hex, @file path, or set GIWA_PRIVATE_KEY)')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .option('--yes', 'Skip the confirmation prompt')
  .option('--expiration <seconds>', 'Expiration time in unix seconds (0 = none)')
  .option('--no-revocable', 'Issue a non-revocable attestation')
  .addHelpText(
    'after',
    `
Use @file path for --key (or GIWA_PRIVATE_KEY env) to avoid exposing the key in shell history.

Examples:
  $ giwa dojang attest code --hash 0xabc... --domain example.com --attester upbit --key 0xabc...
  $ giwa dojang attest code --hash 0xabc... --domain example.com --attester upbit --key @key.txt --yes
  $ giwa --json dojang attest code --hash 0xabc... --domain example.com --attester upbit --key @key.txt`,
  )
  .action(async function (
    this: Command,
    opts: {
      hash: string;
      domain: string;
      attester: string;
      recipient?: string;
      key?: string;
      rpc?: string; preconf?: boolean;
      yes?: boolean;
      expiration?: string;
      revocable?: boolean;
    },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const attesterId = resolveAttesterId(opts.attester);
      const codeHash = parseBytes32(opts.hash, '--hash');
      const client = resolveWriteClient(opts);

      const proceed = await confirmOrSkip(
        {
          type: 'code',
          recipient: opts.recipient ?? client.address,
          chain: client.chain.name,
          attester: attesterId,
          signer: client.address,
          codeHash,
          domain: opts.domain,
        },
        opts,
        json,
      );
      if (!proceed) {
        console.log('Aborted.');
        return;
      }

      const result = await attestVerifiedCode(client, {
        codeHash,
        domain: opts.domain,
        attesterId,
        address: opts.recipient as `0x${string}` | undefined,
        expirationTime: opts.expiration ? parseUint(opts.expiration, '--expiration') : undefined,
        revocable: opts.revocable,
      });

      printSuccess(
        {
          type: 'code',
          codeHash,
          domain: opts.domain,
          hash: result.hash,
          status: result.receipt.status,
          inclusion: await reportInclusion(client, result.receipt),
        },
        json,
      );
    }, { json });
  });

// ── giwa dojang attest balance <recipient> ────────────────────────
attestCommand
  .command('balance <recipient>')
  .description('Issue a balance-verification attestation')
  .requiredOption('--coin <ticker>', 'Coin ticker (e.g. ETH) or raw uint256 coinType')
  .requiredOption('--snapshot <timestamp>', 'Unix timestamp (uint64) of the snapshot')
  .requiredOption('--amount <n>', 'Verified amount (raw integer, base units)')
  .requiredOption('--salt <bytes32>', 'Merkle salt (bytes32 hex)')
  .requiredOption(
    '--proofs <list>',
    'Comma-separated bytes32 proofs, or @file.json containing a JSON array of hex strings',
  )
  .requiredOption(
    '--attester <id>',
    `${ATTESTER_OPTION_DESCRIPTION} — must be registered to the signing account, which attested its balance root`,
  )
  .option('--key <hex>', 'Signer private key (hex, @file path, or set GIWA_PRIVATE_KEY)')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .option('--yes', 'Skip the confirmation prompt')
  .option('--expiration <seconds>', 'Expiration time in unix seconds (0 = none)')
  .option('--no-revocable', 'Issue a non-revocable attestation')
  .addHelpText(
    'after',
    `
Use @file path for --key (or GIWA_PRIVATE_KEY env) to avoid exposing the key in shell history.

Examples:
  $ giwa dojang attest balance 0x568C... --coin ETH --snapshot 1700000000 --amount 1000000000000000000 \\
      --salt 0xabc... --proofs 0xdef...,0x123... --attester upbit --key 0xabc...
  $ giwa dojang attest balance 0x568C... --coin ETH --snapshot 1700000000 --amount 1000000000000000000 \\
      --salt 0xabc... --proofs @proofs.json --attester upbit --key @key.txt --yes
  $ giwa --json dojang attest balance 0x568C... --coin ETH --snapshot 1700000000 --amount 1000000000000000000 \\
      --salt 0xabc... --proofs 0xdef... --attester upbit --key @key.txt`,
  )
  .action(async function (
    this: Command,
    recipient: string,
    opts: {
      coin: string;
      snapshot: string;
      amount: string;
      salt: string;
      proofs: string;
      attester: string;
      key?: string;
      rpc?: string; preconf?: boolean;
      yes?: boolean;
      expiration?: string;
      revocable?: boolean;
    },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const attesterId = resolveAttesterId(opts.attester);
      const client = resolveWriteClient(opts);

      // All-digit value → raw uint256 coinType; otherwise a ticker the SDK encodes.
      const coinType: bigint | string = resolveCoinType(opts.coin);
      const snapshotAt = parseUint(opts.snapshot, '--snapshot');
      const amount = parseUint(opts.amount, '--amount');
      const salt = parseBytes32(opts.salt, '--salt');
      const proofs = parseProofs(opts.proofs);

      const proceed = await confirmOrSkip(
        {
          type: 'balance',
          recipient,
          chain: client.chain.name,
          attester: attesterId,
          signer: client.address,
          coin: opts.coin,
          snapshot: snapshotAt.toString(),
          amount: amount.toString(),
          proofs: `${proofs.length} entr${proofs.length === 1 ? 'y' : 'ies'}`,
        },
        opts,
        json,
      );
      if (!proceed) {
        console.log('Aborted.');
        return;
      }

      const result = await attestVerifiedBalance(client, {
        address: recipient as `0x${string}`,
        coinType,
        snapshotAt,
        amount,
        salt,
        proofs,
        attesterId, // REQUIRED here — resolves the BalanceRoot refUID.
        expirationTime: opts.expiration ? parseUint(opts.expiration, '--expiration') : undefined,
        revocable: opts.revocable,
      });

      printSuccess(
        {
          type: 'balance',
          recipient,
          coin: opts.coin,
          amount: amount.toString(),
          hash: result.hash,
          status: result.receipt.status,
          inclusion: await reportInclusion(client, result.receipt),
        },
        json,
      );
    }, { json });
  });

dojangCommand.addCommand(attestCommand);
