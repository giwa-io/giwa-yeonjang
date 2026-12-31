import { createPublicClient, http, isAddress } from 'viem';
import type { Address, Chain } from 'viem';
import { getDojangAddresses, PREDEPLOYS } from '@giwa-io/core';

export interface DoctorCheck {
  name: string;
  status: 'pass' | 'fail' | 'skip';
  message: string;
}

/** Read-only diagnostics. Never copy URLs, RPC bodies or raw errors into output. */
export async function diagnoseNetwork(options: {
  chain: Chain; rpcUrl?: string; bundlerUrl?: string; entryPoint: Address; maxBlockAge: number;
}): Promise<{ healthy: boolean; chainId: number; checks: DoctorCheck[] }> {
  const checks: DoctorCheck[] = [];
  const add = (name: string, status: DoctorCheck['status'], message: string) => checks.push({ name, status, message });
  const client = createPublicClient({ chain: options.chain,
    transport: http(options.rpcUrl, { timeout: 8_000, retryCount: 0 }) });
  let correctChain = false;
  try {
    const chainId = await client.getChainId();
    correctChain = chainId === options.chain.id;
    add('rpc-chain', correctChain ? 'pass' : 'fail', correctChain
      ? `RPC serves chain ${chainId}.` : `RPC serves chain ${chainId}; configure an endpoint for chain ${options.chain.id}.`);
  } catch {
    add('rpc-chain', 'fail', 'RPC request failed. Check the endpoint, access credentials and connectivity.');
  }
  if (correctChain) {
    try {
      // Even --preconf uses latest here: health checks need a sealed block.
      const block = await client.getBlock({ blockTag: 'latest' });
      const age = Math.floor(Date.now() / 1000) - Number(block.timestamp);
      const fresh = Number.isFinite(age) && age >= -30 && age <= options.maxBlockAge;
      add('block-freshness', fresh ? 'pass' : 'fail', fresh
        ? `Latest sealed block is ${Math.max(0, age)} seconds old.`
        : 'Latest sealed block is stale or its timestamp is in the future. Check node sync and the local clock.');
    } catch {
      add('block-freshness', 'fail', 'Could not read the latest sealed block. Check RPC access and node sync.');
    }
    const addresses = getDojangAddresses(options.chain);
    if (!addresses) {
      add('dojang', 'skip', 'No Dojang deployment is configured for this chain.');
    } else {
      const contracts = { EAS: PREDEPLOYS.EAS, SchemaRegistry: PREDEPLOYS.SCHEMA_REGISTRY,
        DojangScroll: addresses.dojangScroll, AttestationIndexer: addresses.attestationIndexer,
        SchemaBook: addresses.schemaBook, DojangAttesterBook: addresses.dojangAttesterBook,
        AddressResolver: addresses.resolvers.address, BalanceResolver: addresses.resolvers.balance,
        BalanceRootResolver: addresses.resolvers.balanceRoot, VerifyCodeResolver: addresses.resolvers.verifyCode };
      // Sequential requests keep this explicit diagnostic gentle on public RPCs.
      for (const [name, address] of Object.entries(contracts)) {
        try {
          const code = await client.getCode({ address, blockTag: 'latest' });
          add('dojang-' + name, code && code !== '0x' ? 'pass' : 'fail', code && code !== '0x'
            ? `${name} has deployed bytecode.` : `${name} has no bytecode. Check deployment configuration.`);
        } catch {
          add('dojang-' + name, 'fail', `${name} bytecode could not be read. Check RPC access.`);
        }
      }
    }
  } else {
    add('block-freshness', 'skip', 'Resolve the RPC chain check before inspecting blocks.');
    add('dojang', 'skip', 'Resolve the RPC chain check before inspecting deployments.');
  }
  if (!options.bundlerUrl) {
    add('bundler', 'skip', 'Pass --bundler to check chain ID and supported EntryPoints.');
  } else {
    try {
      const request = async (method: string, id: number): Promise<unknown> => {
        const response = await fetch(options.bundlerUrl!, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params: [] }),
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) throw new Error('Bundler HTTP failure');
        const data: unknown = await response.json();
        const value = data as { jsonrpc?: unknown; id?: unknown; error?: unknown; result?: unknown } | null;
        if (!value || value.jsonrpc !== '2.0' || value.id !== id || value.error !== undefined
          || !Object.hasOwn(value, 'result')) throw new Error('Invalid bundler response');
        return value.result;
      };
      const chain = await request('eth_chainId', 1);
      if (typeof chain !== 'string' || !/^0x[0-9a-f]+$/i.test(chain) || BigInt(chain) !== BigInt(options.chain.id)) {
        add('bundler', 'fail', 'Bundler chain ID differs from the selected chain or is invalid. Check --bundler.');
      } else {
        const entries = await request('eth_supportedEntryPoints', 2);
        const supported = Array.isArray(entries) && entries.length > 0
          && entries.every((entry) => typeof entry === 'string' && isAddress(entry))
          && entries.some((entry: string) => entry.toLowerCase() === options.entryPoint.toLowerCase());
        add('bundler', supported ? 'pass' : 'fail', supported
          ? 'Bundler serves the selected chain and supports the requested EntryPoint.'
          : 'Bundler does not advertise the requested EntryPoint. Check its version or --entry-point.');
      }
    } catch {
      add('bundler', 'fail', 'Bundler request failed or returned an invalid response. Check connectivity and ERC-4337 RPC support.');
    }
  }
  return { healthy: !checks.some((check) => check.status === 'fail'), chainId: options.chain.id, checks };
}
