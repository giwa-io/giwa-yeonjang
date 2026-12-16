import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

import { transferCommand } from '../../src/commands/transfer';

const MOCK_HASH = '0xabc123def456';
const MOCK_FROM = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const MOCK_TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const MOCK_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

vi.mock('@giwa-io/core', () => {
  class GIWAError extends Error {
    code: string;
    constructor(opts: { code: string; message: string }) {
      super(opts.message);
      this.code = opts.code;
    }
    toJSON() { return { code: this.code, message: this.message }; }
  }
  return {
    createLocalAccount: vi.fn(() => ({
      address: MOCK_FROM,
      type: 'local',
    })),
    // Flashblocks: commands report whether the receipt's block is sealed.
    getReceiptInclusion: vi.fn(async () => 'preconfirmed'),
    createGIWAClient: vi.fn(({ account }: { account: unknown }) => ({
      account,
      address: MOCK_FROM,
    })),
    transferEth: vi.fn(async () => ({
      hash: MOCK_HASH,
      from: MOCK_FROM,
      to: MOCK_TO,
      receipt: { status: 'success' },
    })),
    transferErc20: vi.fn(),
    GIWAError,
    GIWAErrorCode: { TRANSFER_FAILED: 'TRANSFER_FAILED' },
  };
});

function createProgram() {
  const program = new Command();
  program.exitOverride();
  program.option('--json', 'JSON output', false);
  program.addCommand(transferCommand);
  return program;
}

describe('transfer eth', () => {
  const savedKey = process.env.GIWA_PRIVATE_KEY;
  const savedRpc = process.env.GIWA_RPC_URL;

  beforeEach(() => { vi.restoreAllMocks(); });
  afterEach(() => {
    if (savedKey === undefined) delete process.env.GIWA_PRIVATE_KEY;
    else process.env.GIWA_PRIVATE_KEY = savedKey;
    if (savedRpc === undefined) delete process.env.GIWA_RPC_URL;
    else process.env.GIWA_RPC_URL = savedRpc;
  });

  it('succeeds in JSON mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'eth',
      '--to', MOCK_TO, '--amount', '1.0', '--key', MOCK_KEY,
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_HASH);
    expect(out.result.from).toBe(MOCK_FROM);
    expect(out.result.to).toBe(MOCK_TO);
    // The receipt arrives as a Flashblocks preconfirmation; say so in the result.
    expect(out.result.inclusion).toBe('preconfirmed');
  });

  it('still reports the sent transaction when the inclusion lookup fails', async () => {
    // The transfer is already on chain. A failing follow-up RPC call must not turn
    // it into an error (exit 1, no hash) — an agent retrying would send it twice.
    const { getReceiptInclusion } = await import('@giwa-io/core');
    vi.mocked(getReceiptInclusion).mockRejectedValueOnce(new Error('over rate limit'));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'eth',
      '--to', MOCK_TO, '--amount', '1.0', '--key', MOCK_KEY,
    ]);

    expect(exitSpy).not.toHaveBeenCalled();
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_HASH);
    expect(out.result.inclusion).toBe('unknown');
  });

  it('passes the Flashblocks chain to the client with --preconf', async () => {
    const { createGIWAClient } = await import('@giwa-io/core');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'eth',
      '--to', MOCK_TO, '--amount', '1.0', '--key', MOCK_KEY, '--preconf',
    ]);

    const params = vi.mocked(createGIWAClient).mock.calls.at(-1)![0] as {
      chain: { rpcUrls: { default: { http: string[] } } };
    };
    expect(params.chain.rpcUrls.default.http[0]).toBe('https://sepolia-rpc-flashblocks.giwa.io');
  });

  it('succeeds in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'transfer', 'eth',
      '--to', MOCK_TO, '--amount', '1.0', '--key', MOCK_KEY,
    ]);

    expect(spy).toHaveBeenCalledWith(expect.stringContaining('hash:'));
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('from:'));
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('to:'));
  });

  it('reads private key from GIWA_PRIVATE_KEY env var', async () => {
    process.env.GIWA_PRIVATE_KEY = MOCK_KEY;
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'eth',
      '--to', MOCK_TO, '--amount', '1.0',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
  });

  it('reads RPC URL from GIWA_RPC_URL env var', async () => {
    process.env.GIWA_RPC_URL = 'https://custom-rpc.example.com';
    const { createGIWAClient } = await import('@giwa-io/core');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'eth',
      '--to', MOCK_TO, '--amount', '1.0', '--key', MOCK_KEY,
    ]);

    expect(createGIWAClient).toHaveBeenCalledWith(
      expect.objectContaining({ rpcUrl: 'https://custom-rpc.example.com' }),
    );
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
  });

  it('errors when no private key provided', async () => {
    delete process.env.GIWA_PRIVATE_KEY;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'eth',
      '--to', MOCK_TO, '--amount', '1.0',
    ]);

    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Private key is required');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('errors when --to is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      createProgram().parseAsync([
        'node', 'giwa', 'transfer', 'eth', '--amount', '1.0', '--key', MOCK_KEY,
      ]),
    ).rejects.toThrow();
  });

  it('errors when --amount is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      createProgram().parseAsync([
        'node', 'giwa', 'transfer', 'eth', '--to', MOCK_TO, '--key', MOCK_KEY,
      ]),
    ).rejects.toThrow();
  });

  it('propagates GIWAError from core', async () => {
    const { transferEth, GIWAError } = await import('@giwa-io/core');
    vi.mocked(transferEth).mockRejectedValueOnce(
      new GIWAError({ code: 'TRANSFER_FAILED', message: 'tx reverted' }),
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'eth',
      '--to', MOCK_TO, '--amount', '1.0', '--key', MOCK_KEY,
    ]);

    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('TRANSFER_FAILED');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
