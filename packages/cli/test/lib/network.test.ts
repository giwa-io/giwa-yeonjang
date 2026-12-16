import { describe, it, expect, afterEach } from 'vitest';
import { giwaSepolia, giwaSepoliaPreconf } from 'viem/chains';

import { resolveNetwork } from '../../src/lib/network';

const saved = { preconf: process.env.GIWA_PRECONF, rpc: process.env.GIWA_RPC_URL };

afterEach(() => {
  if (saved.preconf === undefined) delete process.env.GIWA_PRECONF;
  else process.env.GIWA_PRECONF = saved.preconf;
  if (saved.rpc === undefined) delete process.env.GIWA_RPC_URL;
  else process.env.GIWA_RPC_URL = saved.rpc;
});

describe('resolveNetwork', () => {
  it('defaults to giwaSepolia and its default endpoint', () => {
    delete process.env.GIWA_PRECONF;
    delete process.env.GIWA_RPC_URL;
    expect(resolveNetwork({})).toEqual({ chain: giwaSepolia, rpcUrl: undefined, preconf: false });
  });

  it('switches to the Flashblocks chain with --preconf', () => {
    delete process.env.GIWA_PRECONF;
    const network = resolveNetwork({ preconf: true });
    expect(network.chain).toBe(giwaSepoliaPreconf);
    expect(network.preconf).toBe(true);
    // Same chain id: only the endpoint and confirmation semantics differ.
    expect(network.chain.id).toBe(giwaSepolia.id);
  });

  it.each(['1', 'true', 'TRUE', 'yes', 'on', ' 1 '])('treats GIWA_PRECONF=%j as on', (value) => {
    process.env.GIWA_PRECONF = value;
    expect(resolveNetwork({}).chain).toBe(giwaSepoliaPreconf);
  });

  it.each(['', '0', 'false', 'no', 'off', 'preconf'])('treats GIWA_PRECONF=%j as off', (value) => {
    process.env.GIWA_PRECONF = value;
    expect(resolveNetwork({}).chain).toBe(giwaSepolia);
  });

  it('keeps an explicit --rpc even with --preconf', () => {
    const network = resolveNetwork({ rpc: 'https://example.test/rpc', preconf: true });
    expect(network.rpcUrl).toBe('https://example.test/rpc');
    expect(network.chain).toBe(giwaSepoliaPreconf);
  });

  it('falls back to GIWA_RPC_URL', () => {
    process.env.GIWA_RPC_URL = 'https://env.test/rpc';
    expect(resolveNetwork({}).rpcUrl).toBe('https://env.test/rpc');
  });
});
