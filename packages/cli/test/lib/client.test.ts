import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { giwaSepolia, giwaSepoliaPreconf } from 'viem/chains';

import { createGIWAClient, createLocalAccount, getBalance, readContract } from '@giwa-io/core';
import { createReadOnlyClient } from '../../src/lib/client';
import { balanceCommand } from '../../src/commands/balance';
import { contractCommand } from '../../src/commands/contract';

// A local JSON-RPC server that records the block tag of each read.
let server: Server;
let url: string;
const tags: Record<string, unknown[]> = {};

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { id, method, params } = JSON.parse(body);
      const result = (() => {
        switch (method) {
          case 'eth_chainId': return '0x164ae';
          case 'eth_getBalance': (tags.balance ??= []).push(params[1]); return '0x1';
          case 'eth_call': (tags.call ??= []).push(params[1]); return '0x' + '00'.repeat(31) + '01';
          default: return null;
        }
      })();
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((done) => server.close(done));
});

const ADDRESS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const read = (client: Parameters<typeof readContract>[0]) => Promise.all([
  getBalance(client, { address: ADDRESS }),
  readContract(client, { address: ADDRESS, signature: 'function decimals() view returns (uint8)' }),
]);

function reset() {
  for (const k of Object.keys(tags)) delete tags[k];
}

/** Run the real CLI commands (no mocks) against the local RPC. */
async function cli(args: string[]) {
  const program = new Command();
  program.exitOverride();
  program.option('--json', 'JSON output', false);
  program.addCommand(balanceCommand);
  program.addCommand(contractCommand);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await program.parseAsync(['node', 'giwa', '--json', ...args, '--rpc', url]);
  } finally {
    log.mockRestore();
  }
}

describe('--preconf reads', () => {
  // Isolated from the shell: an exported GIWA_PRECONF=1 would turn every
  // flag-less call into a preconf one. unstubAllEnvs restores the original.
  beforeEach(() => {
    vi.stubEnv('GIWA_PRECONF', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['balance', ['balance', ADDRESS], 'balance'],
    ['contract read', ['contract', 'read', ADDRESS, 'function decimals() view returns (uint8)'], 'call'],
  ])("%s sends block tag 'pending' with --preconf and 'latest' without", async (_label, args, kind) => {
    // From the command line down to the request: a command that dropped the
    // chain resolveNetwork picked would send 'latest' here.
    reset();
    await cli([...args, '--preconf']);
    expect(tags[kind]).toEqual(['pending']);

    reset();
    await cli(args);
    expect(tags[kind]).toEqual(['latest']);
  });

  it('honours GIWA_PRECONF=1 the same way', async () => {
    reset();
    vi.stubEnv('GIWA_PRECONF', '1');
    await cli(['balance', ADDRESS]);
    expect(tags.balance).toEqual(['pending']);
  });

  it("sends 'pending' through createGIWAClient too (write commands' client)", async () => {
    reset();
    const account = createLocalAccount({ privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' });
    await read(createGIWAClient({ account, rpcUrl: url, chain: giwaSepoliaPreconf }));
    expect(tags.balance).toEqual(['pending']);
    expect(tags.call).toEqual(['pending']);
  });

  it('accepts a read-only client where reads are concerned', async () => {
    reset();
    await read(createReadOnlyClient(url, giwaSepolia));
    expect(tags.balance).toEqual(['latest']);
    expect(tags.call).toEqual(['latest']);
  });
});
