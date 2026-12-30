import { Command } from 'commander';
import { isAddress } from 'viem';
import { getBalance, getTokenBalance, searchTokens, GIWAError, GIWAErrorCode } from '@giwa-io/core';

import { runAction } from '../lib/run';
import { createReadOnlyClient } from '../lib/client';
import { PRECONF_OPTION_DESCRIPTION, resolveNetwork } from '../lib/network';
import { printTokenTable } from '../lib/token-display';
import { printJson } from '../lib/output';
import { sanitizeForTerminal } from '../lib/sanitize';

export const balanceCommand = new Command('balance')
  .description('Check ETH or token balance')
  .argument('<address>', 'Account address to check')
  .option('--token <value>', 'Token address or name/symbol')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .addHelpText('after', `
Examples:
  $ giwa balance 0x7099...79C8
  $ giwa balance 0x7099...79C8 --token 0xA0b8...eB48
  $ giwa balance 0x7099...79C8 --token usdc`)
  .action(async function (this: Command, address: string, opts: { token?: string; rpc?: string; preconf?: boolean }) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = createReadOnlyClient(rpcUrl, chain);

      if (!opts.token) {
        const result = await getBalance(client, { address: address as `0x${string}` });
        if (json) {
          printJson({ ok: true, result });
        } else {
          console.log(`Balance: ${result.formatted} ETH`);
          console.log(`Address: ${result.address}`);
        }
        return;
      }

      // Resolve token address (direct or via search)
      let tokenAddress: `0x${string}`;

      if (isAddress(opts.token)) {
        tokenAddress = opts.token as `0x${string}`;
      } else {
        const tokens = await searchTokens(client, { query: opts.token });

        if (tokens.length === 0) {
          throw new Error(`No tokens found matching "${opts.token}".`);
        }

        if (tokens.length > 1) {
          if (!json) {
            printTokenTable(tokens, console.error);
          }
          throw new GIWAError({
            code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
            message: `Multiple tokens match "${opts.token}". Use a token address.`,
            details: { matches: tokens },
          });
        }

        tokenAddress = tokens[0].address;
      }

      const result = await getTokenBalance(client, {
        token: tokenAddress,
        address: address as `0x${string}`,
      });
      if (json) {
        printJson({ ok: true, result });
      } else {
        // The token symbol is contract-controlled, so it is sanitised before
        // printing. Address and formatted amount are ours.
        const symbol = sanitizeForTerminal(result.symbol);
        console.log(`Token:   ${symbol} (${result.token})`);
        console.log(`Balance: ${result.formatted} ${symbol}`);
        console.log(`Address: ${result.address}`);
      }
    }, { json });
  });
