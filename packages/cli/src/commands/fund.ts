import { Command } from 'commander';
import { createPublicClient, http, parseUnits, keccak256, toHex, formatUnits, zeroAddress, type LocalAccount } from 'viem';
import {
  createLocalAccount,
  createGIWAClient,
  toGIWASmartAccount,
  fundAgent,
  getPolicy,
  getRemainingBudget,
} from '@giwa-io/core';

import { printSuccess } from '../lib/output';
import { runAction } from '../lib/run';
import { resolveOption } from '../lib/env';
import { createReadOnlyClient } from '../lib/client';
import { PRECONF_OPTION_DESCRIPTION, resolveNetwork } from '../lib/network';
import { reportInclusion } from '../lib/inclusion';

/** Resolve a policy ID string to a 32-byte hex value.
 * - If already a 0x-prefixed hex string, validates it is exactly 32 bytes (64 hex chars).
 * - Otherwise, treats the input as a policy name and hashes it with keccak256.
 */
function resolvePolicyId(input: string): `0x${string}` {
  if (input.startsWith('0x')) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(input)) {
      throw new Error(
        `Invalid policy ID: must be a 32-byte hex string (0x + 64 hex chars), got "${input}".`,
      );
    }
    return input as `0x${string}`;
  }
  return keccak256(toHex(input));
}

/** Format a Unix timestamp for display. 0 means "no restriction" in the contract. */
function fmtTime(t: number): string {
  if (t === 0) return '(no restriction)';
  // The policy's uint48 seconds can exceed the range of JavaScript dates.
  const date = new Date(t * 1000);
  return Number.isNaN(date.getTime()) ? `${t} (Unix seconds)` : date.toISOString();
}

/** ABI for ERC-20 decimals() and symbol() calls */
const erc20Abi = [
  { name: 'decimals', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { name: 'symbol', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
] as const;

/** Resolve token decimals: 18 for native ETH, fetched from contract for ERC-20 */
async function resolveTokenDecimals(
  readClient: ReturnType<typeof createReadOnlyClient>,
  token: `0x${string}`,
): Promise<number> {
  if (token === zeroAddress) return 18;
  return readClient.publicClient.readContract({
    address: token,
    abi: erc20Abi,
    functionName: 'decimals',
  });
}

/** Resolve token symbol: "ETH" for native, fetched from contract for ERC-20 */
async function resolveTokenSymbol(
  readClient: ReturnType<typeof createReadOnlyClient>,
  token: `0x${string}`,
): Promise<string> {
  if (token === zeroAddress) return 'ETH';
  try {
    return await readClient.publicClient.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'symbol',
    });
  } catch {
    return token; // fallback to address if symbol() not available
  }
}

/** Resolve cap display info (decimals, unit, symbol) from a policy's oracle mode and token. */
async function resolveCapDisplay(
  readClient: ReturnType<typeof createReadOnlyClient>,
  policy: { oracleMode: number; token: string },
): Promise<{ tokenSymbol: string; capDecimals: number; capUnit: string; tokenDisplay: string }> {
  const token = policy.token as `0x${string}`;
  const tokenSymbol = await resolveTokenSymbol(readClient, token);
  const capDecimals = policy.oracleMode === 0 ? 8 : await resolveTokenDecimals(readClient, token);
  const capUnit = policy.oracleMode === 0 ? 'USD' : tokenSymbol;
  const tokenDisplay = policy.token === zeroAddress ? `${tokenSymbol} (native)` : `${tokenSymbol} (${policy.token})`;
  return { tokenSymbol, capDecimals, capUnit, tokenDisplay };
}

export const fundCommand = new Command('fund').description('Agent funding operations');

// ── giwa fund request ──────────────────────────────────────────
fundCommand
  .command('request')
  .description('Request funds from a human wallet (agent-side)')
  .requiredOption('--human-wallet <addr>', 'Human EOA with registered policy')
  .requiredOption('--policy-id <hex>', 'Policy ID (hex) or policy name')
  .requiredOption('--amount <amount>', 'Amount in token units (e.g. "0.01" for ETH, "1.5" for ERC-20)')
  .option('--key <hex>', 'Agent private key (or set GIWA_PRIVATE_KEY)')
  .option('--recipient <addr>', 'Recipient address (default: agent address)')
  .option('--max-notional <e8>', 'Max notional E8 for slippage protection (default: 0 = unlimited)')
  .option('--deadline <seconds>', 'Deadline in seconds from now (default: 300)')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .option('--bundler-url <url>', 'Bundler URL for UserOp (or set GIWA_BUNDLER_URL)')
  .option('--factory <addr>', 'GIWASmartAccountFactory address (enables 4337 mode)')
  .addHelpText(
    'after',
    `
Examples:
  # EOA mode
  $ giwa fund request --human-wallet 0x568C... --policy-id my-policy --amount 0.001 --key 0xabc...
  # 4337 Smart Account mode
  $ giwa fund request --human-wallet 0x568C... --policy-id my-policy --amount 0.001 --key 0xabc... \\
      --factory 0x29e1... --bundler-url https://sepolia-bundler.giwa.io`,
  )
  .action(async function (
    this: Command,
    opts: {
      humanWallet: string;
      policyId: string;
      amount: string;
      key?: string;
      recipient?: string;
      maxNotional?: string;
      deadline?: string;
      rpc?: string;
      preconf?: boolean;
      bundlerUrl?: string;
      factory?: string;
    },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const privateKey = resolveOption(opts.key, 'GIWA_PRIVATE_KEY');
      if (!privateKey) throw new Error('Private key required. Use --key or set GIWA_PRIVATE_KEY.');
      if (!privateKey.startsWith('0x') || privateKey.length !== 66) {
        throw new Error('Invalid private key format: must start with 0x and be 66 characters (32 bytes).');
      }

      const { rpcUrl, chain } = resolveNetwork(opts);
      const bundlerUrl = resolveOption(opts.bundlerUrl, 'GIWA_BUNDLER_URL');

      if (opts.factory && !bundlerUrl) {
        throw new Error('--bundler-url (or GIWA_BUNDLER_URL) is required when using 4337 mode (--factory).');
      }

      const signer = createLocalAccount({ privateKey: privateKey as `0x${string}` }) as LocalAccount;

      const policyId = resolvePolicyId(opts.policyId);

      let client;
      let recipient: `0x${string}`;

      if (opts.factory && bundlerUrl) {
        // 4337 Smart Account mode
        const publicClient = createPublicClient({
          chain,
          transport: http(rpcUrl),
        });

        const smartAccount = await toGIWASmartAccount({
          client: publicClient,
          owners: [{ type: 'address', address: signer.address }],
          signer,
          factoryAddress: opts.factory as `0x${string}`,
        });

        client = createGIWAClient({
          account: smartAccount,
          rpcUrl,
          chain,
          bundlerUrl,
        });

        recipient = (opts.recipient ?? smartAccount.address) as `0x${string}`;
      } else {
        // EOA mode
        client = createGIWAClient({ account: signer, rpcUrl, chain });
        recipient = (opts.recipient ?? signer.address) as `0x${string}`;
      }

      // Amount is always in raw token units regardless of oracle mode.
      // Derive decimals from the token address (18 for native ETH, fetched for ERC-20).
      const readClient = createReadOnlyClient(rpcUrl, chain);
      const policy = await getPolicy(readClient, {
        humanWallet: opts.humanWallet as `0x${string}`,
        policyId,
      });
      const tokenDecimals = await resolveTokenDecimals(readClient, policy.token as `0x${string}`);
      const amount = parseUnits(opts.amount, tokenDecimals);

      const maxNotionalE8 = opts.maxNotional ? BigInt(opts.maxNotional) : 0n;
      const deadlineSec = opts.deadline ? Number(opts.deadline) : 300;
      const deadline = BigInt(Math.floor(Date.now() / 1000) + deadlineSec);

      const result = await fundAgent(client, signer, {
        humanWallet: opts.humanWallet as `0x${string}`,
        policyId,
        recipient,
        amount,
        maxNotionalE8,
        deadline,
      });

      printSuccess(
        {
          hash: result.hash,
          // 4337 mode: the operation's own key — the bundle (hash) can carry others.
          ...(result.userOpHash && { userOpHash: result.userOpHash }),
          policyId: result.policyId,
          amount: result.amount.toString(),
          status: result.receipt.status,
          inclusion: await reportInclusion(client, result.receipt),
        },
        json,
      );
    }, { json });
  });

// ── giwa fund policy ──────────────────────────────────────────
fundCommand
  .command('policy')
  .description('View a funding policy')
  .requiredOption('--human-wallet <addr>', 'Human EOA address')
  .requiredOption('--policy-id <hex>', 'Policy ID (hex) or policy name')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .action(async function (
    this: Command,
    opts: { humanWallet: string; policyId: string; rpc?: string; preconf?: boolean },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = createReadOnlyClient(rpcUrl, chain);

      const policyId = resolvePolicyId(opts.policyId);

      const policy = await getPolicy(client, {
        humanWallet: opts.humanWallet as `0x${string}`,
        policyId,
      });

      if (json) {
        printSuccess(policy as unknown as Record<string, unknown>, json);
      } else {
        const { capDecimals, capUnit, tokenDisplay } = await resolveCapDisplay(client, policy);
        console.log(`Policy ID:      ${policyId}`);
        console.log(`Enabled:        ${policy.enabled}`);
        console.log(`Agent Wallet:   ${policy.agentWallet}`);
        console.log(`Token:          ${tokenDisplay}`);
        console.log(`Oracle Mode:    ${policy.oracleMode === 0 ? 'SINGLE_FEED' : 'TOKEN_UNIT_FALLBACK'}`);
        console.log(`Per-TX Cap:     ${formatUnits(policy.perTxCapE8, capDecimals)} ${capUnit}`);
        console.log(`Period Cap:     ${formatUnits(policy.periodCapE8, capDecimals)} ${capUnit}`);
        console.log(`Period:         ${policy.period / 86400} day(s)`);
        console.log(`Valid After:    ${fmtTime(policy.validAfter)}`);
        console.log(`Valid Until:    ${fmtTime(policy.validUntil)}`);
        console.log(`Price Feed:     ${policy.priceFeed}`);
        console.log(`Emergency Stop: ${policy.emergencyStopped}`);
      }
    }, { json });
  });

// ── giwa fund budget ──────────────────────────────────────────
fundCommand
  .command('budget')
  .description('Check remaining budget in current period')
  .requiredOption('--human-wallet <addr>', 'Human EOA address')
  .requiredOption('--policy-id <hex>', 'Policy ID (hex) or policy name')
  .option('--rpc <url>', 'RPC URL (or set GIWA_RPC_URL)')
  .option('--preconf', PRECONF_OPTION_DESCRIPTION)
  .action(async function (
    this: Command,
    opts: { humanWallet: string; policyId: string; rpc?: string; preconf?: boolean },
  ) {
    const json = !!this.optsWithGlobals().json;
    await runAction(async () => {
      const { rpcUrl, chain } = resolveNetwork(opts);
      const client = createReadOnlyClient(rpcUrl, chain);

      const policyId = resolvePolicyId(opts.policyId);

      const budget = await getRemainingBudget(client, {
        humanWallet: opts.humanWallet as `0x${string}`,
        policyId,
      });

      if (json) {
        const { policy: _policy, ...budgetOnly } = budget;
        printSuccess(budgetOnly as unknown as Record<string, unknown>, json);
      } else {
        const { capDecimals, capUnit, tokenDisplay } = await resolveCapDisplay(client, budget.policy);
        console.log(`Token:       ${tokenDisplay}`);
        console.log(`Period Cap:  ${formatUnits(budget.periodCapE8, capDecimals)} ${capUnit}`);
        console.log(`Used:        ${formatUnits(budget.usedE8, capDecimals)} ${capUnit}`);
        console.log(`Remaining:   ${formatUnits(budget.remainingE8, capDecimals)} ${capUnit}`);
      }
    }, { json });
  });

