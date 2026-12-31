import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { giwaSepolia } from 'viem/chains';
import { entryPoint09Address } from 'viem/account-abstraction';
import { diagnoseNetwork } from '../../src/lib/doctor';

const mocks = vi.hoisted(() => ({ chain: vi.fn(), block: vi.fn(), code: vi.fn() }));
vi.mock('viem', async (original) => ({ ...await original<typeof import('viem')>(),
  createPublicClient: () => ({ getChainId: mocks.chain, getBlock: mocks.block, getCode: mocks.code }) }));
const options = { chain: giwaSepolia, entryPoint: entryPoint09Address, maxBlockAge: 60 };
beforeEach(() => {
  mocks.chain.mockReset().mockResolvedValue(91342);
  mocks.block.mockReset().mockResolvedValue({ timestamp: BigInt(Math.floor(Date.now() / 1000)) });
  mocks.code.mockReset().mockResolvedValue('0x6000');
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const bundler = (chain: unknown = '0x164ce', entries: unknown = [entryPoint09Address]) => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url, init) => {
    const request = JSON.parse(init.body);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: request.id,
      result: request.method === 'eth_chainId' ? chain : entries }) };
  }));
};

describe('network doctor', () => {
  it('checks all ten known contracts and sealed block freshness without a signer', async () => {
    const result = await diagnoseNetwork(options);
    expect(result.healthy).toBe(true);
    expect(mocks.block).toHaveBeenCalledWith({ blockTag: 'latest' });
    expect(mocks.code).toHaveBeenCalledTimes(10);
    expect(result.checks.find(c => c.name === 'bundler')?.status).toBe('skip');
  });
  it('does not inspect deployments on the wrong chain', async () => {
    mocks.chain.mockResolvedValue(1);
    expect((await diagnoseNetwork(options)).healthy).toBe(false);
    expect(mocks.code).not.toHaveBeenCalled();
    expect(mocks.block).not.toHaveBeenCalled();
  });
  it('sanitizes connectivity errors and still reports skipped checks', async () => {
    mocks.chain.mockRejectedValue(new Error('https://secret-key.example'));
    const result = await diagnoseNetwork(options);
    expect(result.healthy).toBe(false);
    expect(JSON.stringify(result)).not.toContain('secret-key');
  });
  it.each([-120, 120, Infinity])('rejects stale or future timestamps %s', async (offset) => {
    mocks.block.mockResolvedValue({ timestamp: offset === Infinity ? 'invalid' : Math.floor(Date.now() / 1000) + offset });
    expect((await diagnoseNetwork(options)).healthy).toBe(false);
  });
  it('reports an unreadable block', async () => {
    mocks.block.mockRejectedValue(new Error('private endpoint'));
    expect((await diagnoseNetwork(options)).healthy).toBe(false);
  });
  it.each(['0x', undefined])('reports missing bytecode %s', async (code) => {
    mocks.code.mockResolvedValueOnce(code);
    expect((await diagnoseNetwork(options)).healthy).toBe(false);
  });
  it('reports unreadable bytecode', async () => {
    mocks.code.mockRejectedValueOnce(new Error('private endpoint'));
    expect((await diagnoseNetwork(options)).healthy).toBe(false);
  });
  it('skips deployments on a chain with no configured Dojang contracts', async () => {
    mocks.chain.mockResolvedValue(999);
    const result = await diagnoseNetwork({ ...options, chain: { ...giwaSepolia, id: 999 } });
    expect(result.healthy).toBe(true);
    expect(result.checks.find(c => c.name === 'dojang')?.status).toBe('skip');
  });
  it('checks the bundler chain and requested EntryPoint', async () => {
    bundler();
    expect((await diagnoseNetwork({ ...options, bundlerUrl: 'http://localhost' })).healthy).toBe(true);
  });
  it.each(['0x1', 'bad', null])('rejects a wrong or invalid bundler chain %s', async (chain) => {
    bundler(chain);
    expect((await diagnoseNetwork({ ...options, bundlerUrl: 'http://localhost' })).healthy).toBe(false);
  });
  it.each([[], ['bad'], null, ['0x0000000000000000000000000000000000000001']])('rejects unsupported EntryPoints %j', async (entries) => {
    bundler('0x164ce', entries);
    expect((await diagnoseNetwork({ ...options, bundlerUrl: 'http://localhost' })).healthy).toBe(false);
  });
  it.each([
    { ok: false },
    { ok: true, json: async () => ({ jsonrpc: '2.0', id: 999, result: '0x164ce' }) },
    { ok: true, json: async () => null },
    { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, error: {} }) },
  ])('reports malformed bundler responses safely', async (response) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    const result = await diagnoseNetwork({ ...options, bundlerUrl: 'http://localhost/private-key' });
    expect(result.healthy).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private-key');
  });
});
