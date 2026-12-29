import { Command } from 'commander';
import { isAddress } from 'viem';
import { getTokenInfo, searchTokens, GIWAError, GIWAErrorCode } from '@giwa-io/core';

import { runAction } from '../lib/run';
import { createReadOnlyClient } from '../lib/client';
import { PRECONF_OPTION_DESCRIPTION, resolveNetwork } from '../lib/network';
import { printTokenTable } from '../lib/token-display';
import { printJson } from '../lib/output';
import { sanitizeForTerminal } from '../lib/sanitize';

function printTokenInfo(info: { symbol: string; name: string; address: string; decimals: number; formattedTotalSupply: string }): void {
  // symbol/name are whatever the token contract returns, so they are sanitised
  // before reaching the terminal. The --json branch needs no such treatment.
  const symbol = sanitizeForTerminal(info.symbol);
  console.log(`Token:    ${symbol}`);
  console.log(`Name:     ${sanitizeForTerminal(info.name)}`);
  console.log(`Address:  ${info.address}`);
  console.log(`Decimals: ${info.decimals}`);
  console.log(`Supply:   ${info.formattedTotalSupply} ${symbol}`);
}

export const tokenCommand = new Command('token').description('Token operations');

tokenCommand
  .command('info <token>')
  .description('Get token info by address or search by name')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .addHelpText('after', `
Examples:
  $ giwa token info 0xA0b8...eB48
  $ giwa token info usdc`)
  .action(async function (this: Command, token: string, opts: { rpc?: string; preconf?: boolean }) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = createReadOnlyClient(rpcUrl, chain);

      if (isAddress(token)) {
        const info = await getTokenInfo(client, { token: token as `0x${string}` });
        if (json) {
          printJson({ ok: true, result: info });
        } else {
          printTokenInfo(info);
        }
        return;
      }

      // Search by name
      const tokens = await searchTokens(client, { query: token });

      if (tokens.length === 0) {
        throw new GIWAError({
          code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
          message: `No tokens found matching "${token}".`,
        });
      }

      if (tokens.length === 1) {
        const info = await getTokenInfo(client, { token: tokens[0].address });
        if (json) {
          printJson({ ok: true, result: info });
        } else {
          printTokenInfo(info);
        }
        return;
      }

      // Multiple results — display table (human mode) then throw
      if (!json) {
        printTokenTable(tokens);
      }
      throw new GIWAError({
        code: GIWAErrorCode.TOKEN_SEARCH_FAILED,
        message: `Multiple tokens match "${token}". Use a token address.`,
        details: { matches: tokens },
      });
    }, { json });
  });
