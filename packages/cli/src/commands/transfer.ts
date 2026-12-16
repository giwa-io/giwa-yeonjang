import { Command } from 'commander';
import {
  createLocalAccount,
  createGIWAClient,
  transferEth,
  transferErc20,
} from '@giwa-io/core';

import { printSuccess } from '../lib/output';
import { runAction } from '../lib/run';
import { resolveOption } from '../lib/env';
import { PRECONF_OPTION_DESCRIPTION, resolveNetwork } from '../lib/network';
import { reportInclusion } from '../lib/inclusion';

function resolveAccountAndClient(opts: { key?: string; rpc?: string; preconf?: boolean }) {
  const privateKey = resolveOption(opts.key, 'GIWA_PRIVATE_KEY');
  if (!privateKey) {
    throw new Error('Private key is required. Use --key or set GIWA_PRIVATE_KEY.');
  }
  const { rpcUrl, chain } = resolveNetwork(opts);
  const account = createLocalAccount({ privateKey: privateKey as `0x${string}` });
  return createGIWAClient({ account, rpcUrl, chain });
}

export const transferCommand = new Command('transfer').description('Transfer assets');

transferCommand
  .command('eth')
  .description('Transfer native ETH')
  .requiredOption('--to <addr>', 'Recipient address')
  .requiredOption('--amount <value>', 'Amount in ETH (e.g. "1.5")')
  .option('--key <hex>', 'Private key (hex, or set GIWA_PRIVATE_KEY)')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .addHelpText('after', `
Examples:
  $ giwa transfer eth --to 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --amount 1.0 --key 0xac09...f2ff80
  $ GIWA_PRIVATE_KEY=0x... giwa --json transfer eth --to 0x... --amount 0.5`)
  .action(async function (this: Command, opts: { to: string; amount: string; key?: string; rpc?: string; preconf?: boolean }) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const client = resolveAccountAndClient(opts);
      const result = await transferEth(client, { to: opts.to as `0x${string}`, amount: opts.amount });
      printSuccess({
        hash: result.hash,
        from: result.from,
        to: result.to,
        status: result.receipt.status,
        inclusion: await reportInclusion(client, result.receipt),
      }, json);
    }, { json });
  });

transferCommand
  .command('erc20')
  .description('Transfer ERC-20 tokens')
  .requiredOption('--token <addr>', 'Token contract address')
  .requiredOption('--to <addr>', 'Recipient address')
  .requiredOption('--amount <value>', 'Amount in human-readable units (e.g. "1.5" for 1.5 USDC)')
  .option('--raw', 'Send raw amount (skip decimal conversion)')
  .option('--key <hex>', 'Private key (hex, or set GIWA_PRIVATE_KEY)')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .addHelpText('after', `
Examples:
  $ giwa transfer erc20 --token 0xA0b8...eB48 --to 0x7099...79C8 --amount 1.5 --key 0xac09...f2ff80
  $ giwa transfer erc20 --token 0xA0b8...eB48 --to 0x7099...79C8 --amount 1000000 --raw --key 0xac09...f2ff80`)
  .action(async function (this: Command, opts: { token: string; to: string; amount: string; raw?: boolean; key?: string; rpc?: string; preconf?: boolean }) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const client = resolveAccountAndClient(opts);
      let amount: bigint | string;
      if (opts.raw) {
        try {
          amount = BigInt(opts.amount);
        } catch {
          throw new Error(
            `Invalid amount: "${opts.amount}" is not a valid integer. ` +
            `--raw requires the amount in the token's smallest unit (e.g. 1000000 for 1 USDC with 6 decimals).`,
          );
        }
      } else {
        amount = opts.amount;
      }
      const result = await transferErc20(client, {
        token: opts.token as `0x${string}`,
        to: opts.to as `0x${string}`,
        amount,
      });
      printSuccess({
        hash: result.hash,
        from: result.from,
        to: result.to,
        status: result.receipt.status,
        inclusion: await reportInclusion(client, result.receipt),
      }, json);
    }, { json });
  });
