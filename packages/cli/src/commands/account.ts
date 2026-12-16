import { Command } from 'commander';
import { generatePrivateKey } from 'viem/accounts';
import { createLocalAccount } from '@giwa-io/core';

import { printSuccess } from '../lib/output';
import { runAction } from '../lib/run';
import { resolveOption } from '../lib/env';

export const accountCommand = new Command('account').description('Manage accounts');

accountCommand
  .command('create')
  .description('Create a new account with a random private key')
  .addHelpText('after', `
Examples:
  $ giwa account create
  $ giwa --json account create`)
  .action(async function (this: Command) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const privateKey = generatePrivateKey();
      const account = createLocalAccount({ privateKey });
      printSuccess({ address: account.address, privateKey }, json);
    }, { json });
  });

accountCommand
  .command('import')
  .description('Import an account from a private key')
  .option('--key <hex>', 'Private key (hex, or set GIWA_PRIVATE_KEY)')
  .addHelpText('after', `
Examples:
  $ giwa account import --key 0xac09...f2ff80
  $ GIWA_PRIVATE_KEY=0xac09...f2ff80 giwa account import`)
  .action(async function (this: Command, opts: { key?: string }) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const privateKey = resolveOption(opts.key, 'GIWA_PRIVATE_KEY');
      if (!privateKey) {
        throw new Error('Private key is required. Use --key or set GIWA_PRIVATE_KEY.');
      }
      const account = createLocalAccount({ privateKey: privateKey as `0x${string}` });
      printSuccess({ address: account.address }, json);
    }, { json });
  });
