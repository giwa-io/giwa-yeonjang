import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

import { accountCommand } from '../../src/commands/account';

vi.mock('viem/accounts', () => ({
  generatePrivateKey: () => '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
}));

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
    createLocalAccount: vi.fn(({ privateKey }: { privateKey: string }) => {
      if (!privateKey) {
        throw new GIWAError({
          code: 'ACCOUNT_INVALID_PRIVATE_KEY',
          message: 'Private key is required.',
        });
      }
      return { address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', privateKey };
    }),
    GIWAError,
    GIWAErrorCode: { ACCOUNT_INVALID_PRIVATE_KEY: 'ACCOUNT_INVALID_PRIVATE_KEY' },
  };
});

function createProgram() {
  const program = new Command();
  program.exitOverride();
  program.option('--json', 'JSON output', false);
  program.addCommand(accountCommand);
  return program;
}

describe('account create', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('outputs address and privateKey (json)', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', '--json', 'account', 'create']);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.address).toBe('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    expect(out.result.privateKey).toBeDefined();
  });

  it('outputs address and privateKey (human)', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'account', 'create']);

    expect(spy).toHaveBeenCalledWith(expect.stringContaining('address:'));
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('privateKey:'));
  });
});

describe('account import', () => {
  const savedKey = process.env.GIWA_PRIVATE_KEY;

  beforeEach(() => { vi.restoreAllMocks(); });
  afterEach(() => {
    if (savedKey === undefined) delete process.env.GIWA_PRIVATE_KEY;
    else process.env.GIWA_PRIVATE_KEY = savedKey;
  });

  it('imports from --key flag (json)', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'account', 'import',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.address).toBe('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    expect(out.result).not.toHaveProperty('privateKey');
  });

  it('imports from GIWA_PRIVATE_KEY env var', async () => {
    process.env.GIWA_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', '--json', 'account', 'import']);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.address).toBe('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
  });

  it('errors when no key provided', async () => {
    delete process.env.GIWA_PRIVATE_KEY;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync(['node', 'giwa', '--json', 'account', 'import']);

    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('CLI_UNKNOWN_ERROR');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
