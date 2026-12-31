import { Command } from 'commander';
import { parseEther } from 'viem';
import type { Abi, Address, Hex } from 'viem';
import {
  parseSignature,
  readContract,
  writeContract,
  createGIWAClient,
  createLocalAccount,
} from '@giwa-io/core';

import { runAction } from '../lib/run';
import { resolveOption } from '../lib/env';
import { printSuccess, printJson } from '../lib/output';
import { bigintReplacer } from '../lib/json';
import { createReadOnlyClient } from '../lib/client';
import { PRECONF_OPTION_DESCRIPTION, resolveNetwork } from '../lib/network';
import { reportInclusion } from '../lib/inclusion';

export const contractCommand = new Command('contract').description('Contract interaction');

// ── Arg parsing ─────────────────────────────────────────────────────────────

/**
 * Parse CLI argument strings into typed values.
 *
 * Auto-conversion rules:
 * - Integer-like strings (e.g. "123", "-456") -> BigInt
 * - "true" / "false" -> boolean
 * - Everything else (addresses, hex, strings) -> kept as-is
 *
 * Note: hex numbers (0xff) are NOT auto-converted — pass as decimal instead.
 * Use --abi with full ABI JSON if auto-conversion doesn't match your needs.
 */
export function parseCliArgs(args: string[], inputs?: readonly { type: string }[]): unknown[] {
  return args.map((arg, index) => {
    if (inputs?.[index]?.type === 'string') return arg;
    if (/^-?\d+$/.test(arg)) return BigInt(arg);
    if (arg === 'true') return true;
    if (arg === 'false') return false;
    return arg;
  });
}

// ── read subcommand ─────────────────────────────────────────────────────────

contractCommand
  .command('read <address> <signature> [args...]')
  .description('Read a contract value (view/pure call)')
  .option('--rpc <url>', 'Custom RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .option('--abi <json>', 'Full ABI JSON — <signature> is used as functionName when this is set')
  .option('--auto-resolve', 'Auto-resolve ABI from Blockscout (use <signature> as functionName)')
  .addHelpText(
    'after',
    `
Note: Include return type in signature for decoded results.
      Without it, the return value will be undefined.

      Declared string inputs stay literal with a signature or unambiguous --abi.
      Other integer args are auto-converted to BigInt, "true"/"false" to boolean.

Examples:
  $ giwa contract read 0xToken "balanceOf(address) view returns (uint256)" 0xUser
  $ giwa --json contract read 0xToken "totalSupply() view returns (uint256)"
  $ giwa contract read 0xToken balanceOf --abi '[...]' 0xUser
  $ giwa contract read 0xToken balanceOf --auto-resolve 0xUser`,
  )
  .action(async function (
    this: Command,
    address: string,
    signature: string,
    args: string[],
    opts: { rpc?: string; preconf?: boolean; abi?: string; autoResolve?: boolean },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = createReadOnlyClient(rpcUrl, chain);

      let result: unknown;
      if (opts.abi) {
        let abi: Abi;
        try {
          abi = JSON.parse(opts.abi) as Abi;
        } catch {
          throw new Error(`Invalid --abi JSON: ${opts.abi.slice(0, 80)}`);
        }
        // Leave ambiguous overloads to the existing conversion rules.
        const matches = Array.isArray(abi) ? abi.filter(
          (item) => item?.type === 'function' && item.name === signature &&
            item.inputs?.length === args.length,
        ) : [];
        const fn = matches.length === 1 ? matches[0] : undefined;
        result = await readContract(client, {
          address: address as Address,
          abi,
          functionName: signature,
          args: parseCliArgs(args, fn?.type === 'function' ? fn.inputs : undefined),
        });
      } else if (opts.autoResolve) {
        result = await readContract(client, {
          address: address as Address,
          autoResolve: true,
          functionName: signature,
          args: parseCliArgs(args),
        });
      } else {
        const [fn] = parseSignature(signature);
        result = await readContract(client, {
          address: address as Address,
          signature,
          args: parseCliArgs(args, fn.type === 'function' ? fn.inputs : undefined),
        });
      }

      if (json) {
        printJson({ ok: true, result });
      } else {
        if (Array.isArray(result)) {
          result.forEach((val, i) => {
            console.log(`[${i}]: ${String(val)}`);
          });
        } else {
          console.log(String(result));
        }
      }
    }, { json });
  });

// ── write subcommand ────────────────────────────────────────────────────────

contractCommand
  .command('write <address> <signature> [args...]')
  .description('Write to a contract (state-changing call)')
  .option('--key <hex>', 'Private key (hex, @file path, or set GIWA_PRIVATE_KEY)')
  .option('--rpc <url>', 'Custom RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .option('--abi <json>', 'Full ABI JSON — <signature> is used as functionName when this is set')
  .option('--auto-resolve', 'Auto-resolve ABI from Blockscout (use <signature> as functionName)')
  .option('--value <eth>', 'ETH value to send, in ETH (for payable functions)')
  .option('--value-wei <wei>', 'ETH value to send, in wei (for payable functions)')
  .addHelpText(
    'after',
    `
Note: Integer args are auto-converted to BigInt, "true"/"false" to boolean.
      Use @file path for --key to avoid exposing private key in shell history.

Examples:
  $ giwa contract write 0xToken "transfer(address,uint256)" 0xTo 1000 --key 0xPK
  $ giwa contract write 0xToken "transfer(address,uint256)" 0xTo 1000 --key @key.txt
  $ giwa --json contract write 0xToken "approve(address,uint256)" 0xSpender 1000 --key 0xPK
  $ giwa contract write 0xAddr "deposit()" --value 1.0 --key 0xPK`,
  )
  .action(async function (
    this: Command,
    address: string,
    signature: string,
    args: string[],
    opts: { key?: string; rpc?: string; preconf?: boolean; abi?: string; autoResolve?: boolean; value?: string; valueWei?: string },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const privateKey = resolveOption(opts.key, 'GIWA_PRIVATE_KEY');
      if (!privateKey) {
        throw new Error('Private key required. Use --key, --key @file, or set GIWA_PRIVATE_KEY env var.');
      }

      const account = createLocalAccount({ privateKey: privateKey as Hex });
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = await createGIWAClient({ account, rpcUrl, chain });

      const parsedArgs = parseCliArgs(args);

      // Parse value for payable functions
      let value: bigint | undefined;
      if (opts.value && opts.valueWei) {
        throw new Error('Cannot specify both --value and --value-wei. Use one or the other.');
      }
      try {
        if (opts.valueWei) {
          value = BigInt(opts.valueWei);
        } else if (opts.value) {
          value = parseEther(opts.value);
        }
      } catch {
        throw new Error(
          opts.valueWei
            ? `Invalid --value-wei: "${opts.valueWei}" is not a valid integer.`
            : `Invalid --value: "${opts.value}" is not a valid ETH amount.`,
        );
      }

      let writeResult: Awaited<ReturnType<typeof writeContract>>;
      if (opts.abi) {
        let abi: Abi;
        try {
          abi = JSON.parse(opts.abi) as Abi;
        } catch {
          throw new Error(`Invalid --abi JSON: ${opts.abi.slice(0, 80)}`);
        }
        writeResult = await writeContract(client as Parameters<typeof writeContract>[0], {
          address: address as Address,
          abi,
          functionName: signature,
          args: parsedArgs,
          value,
        });
      } else if (opts.autoResolve) {
        writeResult = await writeContract(client as Parameters<typeof writeContract>[0], {
          address: address as Address,
          autoResolve: true,
          functionName: signature,
          args: parsedArgs,
          value,
        });
      } else {
        writeResult = await writeContract(client as Parameters<typeof writeContract>[0], {
          address: address as Address,
          signature,
          args: parsedArgs,
          value,
        });
      }

      const inclusion = await reportInclusion(client, writeResult.receipt);

      if (json) {
        printJson({
          ok: true,
          result: {
            hash: writeResult.hash,
            status: writeResult.receipt.status,
            inclusion,
            blockNumber: writeResult.receipt.blockNumber?.toString(),
            gasUsed: writeResult.receipt.gasUsed?.toString(),
          },
        });
      } else {
        printSuccess({
          hash: writeResult.hash,
          status: writeResult.receipt.status,
          inclusion,
          blockNumber: String(writeResult.receipt.blockNumber ?? 'pending'),
          gasUsed: String(writeResult.receipt.gasUsed ?? 'unknown'),
        }, false);
      }
    }, { json });
  });
