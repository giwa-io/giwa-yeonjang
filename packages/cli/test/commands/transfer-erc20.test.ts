import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

import { transferCommand } from '../../src/commands/transfer';

const MOCK_HASH = '0xabc123def456';
const MOCK_FROM = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const MOCK_TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const MOCK_TOKEN = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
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
    transferEth: vi.fn(),
    transferErc20: vi.fn(async () => ({
      hash: MOCK_HASH,
      from: MOCK_FROM,
      to: MOCK_TO,
      receipt: { status: 'success' },
    })),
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

describe('transfer erc20', () => {
  const savedKey = process.env.GIWA_PRIVATE_KEY;
  const savedRpc = process.env.GIWA_RPC_URL;

  beforeEach(() => { vi.restoreAllMocks(); });
  afterEach(() => {
    if (savedKey === undefined) delete process.env.GIWA_PRIVATE_KEY;
    else process.env.GIWA_PRIVATE_KEY = savedKey;
    if (savedRpc === undefined) delete process.env.GIWA_RPC_URL;
    else process.env.GIWA_RPC_URL = savedRpc;
  });

  it('succeeds in JSON mode with --raw', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'erc20',
      '--token', MOCK_TOKEN, '--to', MOCK_TO, '--amount', '1000000', '--raw', '--key', MOCK_KEY,
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_HASH);
    expect(out.result.from).toBe(MOCK_FROM);
    expect(out.result.to).toBe(MOCK_TO);
  });

  it('succeeds in human mode with --raw', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'transfer', 'erc20',
      '--token', MOCK_TOKEN, '--to', MOCK_TO, '--amount', '1000000', '--raw', '--key', MOCK_KEY,
    ]);

    expect(spy).toHaveBeenCalledWith(expect.stringContaining('hash:'));
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('from:'));
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('to:'));
  });

  it('passes string amount to core when --raw is not set', async () => {
    const { transferErc20 } = await import('@giwa-io/core');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'erc20',
      '--token', MOCK_TOKEN, '--to', MOCK_TO, '--amount', '1.5', '--key', MOCK_KEY,
    ]);

    expect(transferErc20).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ amount: '1.5' }),
    );
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
  });

  it('reads private key from GIWA_PRIVATE_KEY env var', async () => {
    process.env.GIWA_PRIVATE_KEY = MOCK_KEY;
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'erc20',
      '--token', MOCK_TOKEN, '--to', MOCK_TO, '--amount', '1000000', '--raw',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
  });

  it('reads RPC URL from GIWA_RPC_URL env var', async () => {
    process.env.GIWA_RPC_URL = 'https://custom-rpc.example.com';
    const { createGIWAClient } = await import('@giwa-io/core');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'erc20',
      '--token', MOCK_TOKEN, '--to', MOCK_TO, '--amount', '1000000', '--raw', '--key', MOCK_KEY,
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
      'node', 'giwa', '--json', 'transfer', 'erc20',
      '--token', MOCK_TOKEN, '--to', MOCK_TO, '--amount', '1000000', '--raw',
    ]);

    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Private key is required');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('errors when --token is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      createProgram().parseAsync([
        'node', 'giwa', 'transfer', 'erc20',
        '--to', MOCK_TO, '--amount', '1000000', '--raw', '--key', MOCK_KEY,
      ]),
    ).rejects.toThrow();
  });

  it('errors when --to is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      createProgram().parseAsync([
        'node', 'giwa', 'transfer', 'erc20',
        '--token', MOCK_TOKEN, '--amount', '1000000', '--raw', '--key', MOCK_KEY,
      ]),
    ).rejects.toThrow();
  });

  it('errors when --amount is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      createProgram().parseAsync([
        'node', 'giwa', 'transfer', 'erc20',
        '--token', MOCK_TOKEN, '--to', MOCK_TO, '--key', MOCK_KEY,
      ]),
    ).rejects.toThrow();
  });

  it('errors on invalid amount with --raw (not a valid integer)', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'erc20',
      '--token', MOCK_TOKEN, '--to', MOCK_TO, '--amount', 'abc', '--raw', '--key', MOCK_KEY,
    ]);

    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Invalid amount');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('handles large BigInt amounts correctly with --raw', async () => {
    const { transferErc20 } = await import('@giwa-io/core');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'erc20',
      '--token', MOCK_TOKEN, '--to', MOCK_TO, '--amount', '999999999999999999999', '--raw', '--key', MOCK_KEY,
    ]);

    expect(transferErc20).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ amount: 999999999999999999999n }),
    );
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
  });

  it('propagates GIWAError from core', async () => {
    const { transferErc20, GIWAError } = await import('@giwa-io/core');
    vi.mocked(transferErc20).mockRejectedValueOnce(
      new GIWAError({ code: 'TRANSFER_FAILED', message: 'insufficient balance' }),
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'transfer', 'erc20',
      '--token', MOCK_TOKEN, '--to', MOCK_TO, '--amount', '1000000', '--raw', '--key', MOCK_KEY,
    ]);

    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('TRANSFER_FAILED');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
