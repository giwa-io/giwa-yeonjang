import { Command, InvalidArgumentError } from 'commander';
import { isAddress } from 'viem';
import type { Address } from 'viem';
import { entryPoint09Address } from 'viem/account-abstraction';
import { diagnoseNetwork } from '../lib/doctor';
import { resolveNetwork, PRECONF_OPTION_DESCRIPTION } from '../lib/network';
import { printJson } from '../lib/output';
import { runAction } from '../lib/run';

export const doctorCommand = new Command('doctor')
  .description('Check RPC, block freshness, Dojang deployments and optional bundler (read-only)')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .option('--bundler <url>', 'Optional ERC-4337 bundler RPC to check')
  .option('--entry-point <address>', 'EntryPoint the bundler must support (default: SDK v0.9)', (value: string) => {
    if (!isAddress(value)) throw new InvalidArgumentError('Expected an Ethereum address.');
    return value;
  }, entryPoint09Address)
  .option('--max-block-age <seconds>', 'Maximum age of the latest sealed block', (value: string) => {
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 86400) {
      throw new InvalidArgumentError('Expected an integer from 1 to 86400.');
    }
    return Number(value);
  }, 60)
  .action(async function (this: Command, opts: {
    rpc?: string; preconf?: boolean; bundler?: string; entryPoint: Address; maxBlockAge: number;
  }) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const { chain, rpcUrl } = resolveNetwork(opts);
      const report = await diagnoseNetwork({ chain, rpcUrl, bundlerUrl: opts.bundler,
        entryPoint: opts.entryPoint, maxBlockAge: opts.maxBlockAge });
      if (json) {
        printJson({ ok: report.healthy, result: report, ...(!report.healthy && {
          error: { code: 'DOCTOR_UNHEALTHY', message: 'One or more required health checks failed.' },
        }) });
      } else {
        for (const check of report.checks) console.log(`${check.status.toUpperCase()} ${check.name}: ${check.message}`);
      }
      if (!report.healthy) process.exitCode = 1;
    }, { json });
  });
