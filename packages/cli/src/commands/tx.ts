import { Command } from 'commander';
import { createReadOnlyClient } from '../lib/client';
import { PRECONF_OPTION_DESCRIPTION, resolveNetwork } from '../lib/network';
import { getTransaction, diagnoseTransaction } from '@giwa-io/core';
import type { Abi, Address } from 'viem';
import type { RawLog } from '@giwa-io/core';

import { runAction } from '../lib/run';
import { printJson } from '../lib/output';
import {
  isDecodedLog,
  ERC20_TRANSFER_TOPIC,
  GIWA_EXPLORER_URL,
  resolveTokenInfo,
  printTransactionInfo,
} from '../lib/tx-display';
import { printDiagnosisResult } from '../lib/diag-display';
import type { TokenInfo } from '../lib/tx-display';

/** Transaction hash shape: `0x` + exactly 64 hex chars. */
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

/**
 * Validate a transaction hash before it reaches the RPC.
 *
 * Passed through unchecked, a malformed hash comes back as "Invalid parameters
 * were provided to the RPC method" — accurate but no help in spotting the typo.
 *
 * Kept local rather than reusing `parseBytes32` from `lib/dojang-resolve`: that
 * module imports Dojang constants from the SDK, and pulling it in here would make
 * every `tx` command depend on them.
 */
function parseTxHash(value: string): `0x${string}` {
  const v = value.trim();
  if (!TX_HASH_RE.test(v)) {
    throw new Error(
      `Invalid transaction hash: "${value}" (expected 0x + 64 hex chars)`,
    );
  }
  return v as `0x${string}`;
}

export const txCommand = new Command('tx').description('Transaction operations');

// ── Command definition ────────────────────────────────────────────────────────

txCommand
  .command('get <hash>')
  .description('Get transaction details by hash')
  .option('--abi <json>', 'ABI JSON string for calldata/log decoding')
  .option('--rpc <url>', 'Custom RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .option('--pretty', 'Pretty-print JSON output (use with --json)')
  .addHelpText(
    'after',
    `
Examples:
  $ giwa tx get 0xabc123...
  $ giwa --json tx get 0xabc123...
  $ giwa --json --pretty tx get 0xabc123...
  $ giwa tx get 0xabc123... --abi '[{"type":"function","name":"transfer",...}]'`,
  )
  .action(async function (
    this: Command,
    hash: string,
    opts: { abi?: string; rpc?: string; preconf?: boolean; pretty?: boolean },
  ) {
    const json = !!this.optsWithGlobals().json;
    const pretty = !!opts.pretty;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = createReadOnlyClient(rpcUrl, chain);
      let abi: Abi | undefined;
      if (opts.abi) {
        try {
          abi = JSON.parse(opts.abi) as Abi;
        } catch {
          throw new Error(`Invalid --abi JSON: ${opts.abi.slice(0, 80)}`);
        }
      }
      const info = await getTransaction(client as Parameters<typeof getTransaction>[0], {
        // Validate the shape here rather than letting a malformed hash reach the
        // RPC, which answers with "Invalid parameters were provided to the RPC
        // method" — accurate but no help in finding the typo.
        hash: parseTxHash(hash),
        abi,
        autoResolve: !abi,
      });

      if (json) {
        printJson({ ok: true, result: info }, pretty ? 2 : undefined);
      } else {
        // Resolve token symbols for transfers display
        const tokenAddrs = new Set<string>();
        if (info.logs) {
          for (const log of info.logs) {
            if (isDecodedLog(log) && log.eventName === 'Transfer') {
              tokenAddrs.add(log.address.toLowerCase());
            } else if ('topics' in log) {
              const raw = log as RawLog;
              if (
                raw.topics[0]?.toLowerCase() === ERC20_TRANSFER_TOPIC &&
                raw.topics.length >= 3
              ) {
                tokenAddrs.add(raw.address.toLowerCase());
              }
            }
          }
        }
        const tokenInfos = new Map<string, TokenInfo>();
        if (tokenAddrs.size > 0) {
          await Promise.all(
            [...tokenAddrs].map(async (addr) => {
              const tokenInfo = await resolveTokenInfo(addr, GIWA_EXPLORER_URL);
              if (tokenInfo) tokenInfos.set(addr, tokenInfo);
            }),
          );
        }
        printTransactionInfo(info, tokenInfos);
      }
    }, { json, pretty });
  });

// ── Diagnose subcommand ──────────────────────────────────────────────────────

txCommand
  .command('diagnose <hash>')
  .description('Diagnose a failed transaction')
  .option('--abi <json>', 'ABI JSON for detailed error decoding')
  .option('--rpc <url>', 'Custom RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .option('--pretty', 'Pretty-print JSON output (use with --json)')
  .addHelpText(
    'after',
    `
Examples:
  $ giwa tx diagnose 0xabc123...
  $ giwa --json tx diagnose 0xabc123...
  $ giwa tx diagnose 0xabc123... --abi '[{"type":"error","name":"InsufficientBalance",...}]'`,
  )
  .action(async function (
    this: Command,
    hash: string,
    opts: { abi?: string; rpc?: string; preconf?: boolean; pretty?: boolean },
  ) {
    const json = !!this.optsWithGlobals().json;
    const pretty = !!opts.pretty;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = createReadOnlyClient(rpcUrl, chain);

      let abi: Abi | undefined;
      if (opts.abi) {
        try {
          abi = JSON.parse(opts.abi) as Abi;
        } catch {
          throw new Error(`Invalid --abi JSON: ${opts.abi.slice(0, 80)}`);
        }
      }

      const result = await diagnoseTransaction(
        client as Parameters<typeof diagnoseTransaction>[0],
        { hash: parseTxHash(hash), abi },
      );

      if (json) {
        printJson({ ok: true, result }, pretty ? 2 : undefined);
      } else {
        printDiagnosisResult(result);
      }
    }, { json, pretty });
  });
