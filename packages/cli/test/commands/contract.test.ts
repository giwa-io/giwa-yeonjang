import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

import { contractCommand } from '../../src/commands/contract';

vi.mock('@giwa-io/core', async (importOriginal) => {
  const { parseSignature } = await importOriginal<typeof import('@giwa-io/core')>();
  class GIWAError extends Error {
    code: string;
    constructor(opts: { code: string; message: string }) {
      super(opts.message);
      this.code = opts.code;
    }
    toJSON() {
      return { code: this.code, message: this.message };
    }
  }
  return {
    parseSignature,
    readContract: vi.fn(),
    writeContract: vi.fn(),
    // Flashblocks: commands report whether the receipt's block is sealed.
    getReceiptInclusion: vi.fn(async () => 'preconfirmed'),
    createGIWAClient: vi.fn(),
    createLocalAccount: vi.fn(({ privateKey }: { privateKey: string }) => ({
      address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
      privateKey,
    })),
    GIWAError,
    GIWAErrorCode: {},
  };
});

function createProgram() {
  const program = new Command();
  program.exitOverride();
  program.option('--json', 'JSON output', false);
  program.addCommand(contractCommand);
  return program;
}

// ── parseCliArgs tests ──────────────────────────────────────────────────────

describe('parseCliArgs', () => {
  it('converts integer strings to BigInt', async () => {
    const { parseCliArgs } = await import('../../src/commands/contract');
    expect(parseCliArgs(['123', '-456', '0'])).toEqual([123n, -456n, 0n]);
  });

  it('converts boolean strings', async () => {
    const { parseCliArgs } = await import('../../src/commands/contract');
    expect(parseCliArgs(['true', 'false'])).toEqual([true, false]);
  });

  it('keeps addresses and other strings as-is', async () => {
    const { parseCliArgs } = await import('../../src/commands/contract');
    expect(parseCliArgs(['0xAbC1230000000000000000000000000000000000', 'hello'])).toEqual([
      '0xAbC1230000000000000000000000000000000000',
      'hello',
    ]);
  });
});

// ── contract read tests ─────────────────────────────────────────────────────

describe('contract read', () => {
  const savedRpc = process.env.GIWA_RPC_URL;

  beforeEach(async () => {
    vi.restoreAllMocks();
    const core = await import('@giwa-io/core');
    (core.readContract as ReturnType<typeof vi.fn>).mockResolvedValue(1000000n);
  });

  afterEach(() => {
    if (savedRpc === undefined) delete process.env.GIWA_RPC_URL;
    else process.env.GIWA_RPC_URL = savedRpc;
  });

  it.each(['signature', 'abi'])('preserves string literals alongside typed %s arguments', async (mode) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const core = await import('@giwa-io/core');
    const signature = 'lookup(string,string,uint256,bool) view returns (bool)';
    const spec = mode === 'abi'
      ? ['lookup', '--abi', JSON.stringify(core.parseSignature(signature))]
      : [signature];
    await createProgram().parseAsync([
      'node', 'giwa', 'contract', 'read',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      ...spec, '000123', 'false', '9007199254740993', 'true',
    ]);
    expect(core.readContract).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ args: ['000123', 'false', 9007199254740993n, true] }),
    );
  });

  it('calls readContract with signature and outputs value (json)', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'read',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'balanceOf(address)',
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result).toBe('1000000');

    const core = await import('@giwa-io/core');
    expect(core.readContract).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        signature: 'balanceOf(address)',
        args: ['0x70997970C51812dc3A010C7d01b50e0d17dc79C8'],
      }),
    );
  });

  it('outputs single value directly in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'contract', 'read',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'balanceOf(address)',
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    ]);

    expect(spy).toHaveBeenCalledWith('1000000');
  });

  it('outputs indexed lines for array results in human mode', async () => {
    const core = await import('@giwa-io/core');
    (core.readContract as ReturnType<typeof vi.fn>).mockResolvedValue([100n, 200n]);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'contract', 'read',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'getReserves()',
    ]);

    expect(spy).toHaveBeenCalledWith('[0]: 100');
    expect(spy).toHaveBeenCalledWith('[1]: 200');
  });

  it('does not require private key (read-only)', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    // No --key flag, no env var
    delete process.env.GIWA_PRIVATE_KEY;
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'read',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'totalSupply()',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
  });

  it('throws error for invalid --abi JSON', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'read',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'balanceOf',
      '--abi', 'not-valid-json{{{',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toMatch(/Invalid --abi JSON/);
  });

  it('calls readContract with --auto-resolve flag', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'read',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'balanceOf',
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      '--auto-resolve',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);

    const core = await import('@giwa-io/core');
    expect(core.readContract).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        autoResolve: true,
        functionName: 'balanceOf',
      }),
    );
  });

  it('handles multi-return tuple result in human mode', async () => {
    const core = await import('@giwa-io/core');
    (core.readContract as ReturnType<typeof vi.fn>).mockResolvedValue([100n, 200n, 1710000000n]);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'contract', 'read',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'getReserves() view returns (uint112,uint112,uint32)',
    ]);

    expect(spy).toHaveBeenCalledWith('[0]: 100');
    expect(spy).toHaveBeenCalledWith('[1]: 200');
    expect(spy).toHaveBeenCalledWith('[2]: 1710000000');
  });

  it('handles boolean return value', async () => {
    const core = await import('@giwa-io/core');
    (core.readContract as ReturnType<typeof vi.fn>).mockResolvedValue(true);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'contract', 'read',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'supportsInterface(bytes4) view returns (bool)',
      '0x80ac58cd',
    ]);

    expect(spy).toHaveBeenCalledWith('true');
  });

  it('passes --rpc option', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    // Just verify no error with --rpc
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'read',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'totalSupply()',
      '--rpc', 'http://custom-rpc.example.com',
    ]);
  });
});

// ── contract write tests ────────────────────────────────────────────────────

const MOCK_WRITE_RESULT = {
  hash: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef' as `0x${string}`,
  receipt: {
    status: 'success' as const,
    blockNumber: 42n,
    transactionHash: '0xdeadbeef' as `0x${string}`,
  },
};

describe('contract write', () => {
  const savedKey = process.env.GIWA_PRIVATE_KEY;
  const savedRpc = process.env.GIWA_RPC_URL;

  beforeEach(async () => {
    vi.restoreAllMocks();
    const core = await import('@giwa-io/core');
    (core.writeContract as ReturnType<typeof vi.fn>).mockResolvedValue(MOCK_WRITE_RESULT);
    (core.createGIWAClient as ReturnType<typeof vi.fn>).mockResolvedValue({});
  });

  afterEach(() => {
    if (savedKey === undefined) delete process.env.GIWA_PRIVATE_KEY;
    else process.env.GIWA_PRIVATE_KEY = savedKey;
    if (savedRpc === undefined) delete process.env.GIWA_RPC_URL;
    else process.env.GIWA_RPC_URL = savedRpc;
  });

  it('calls writeContract and outputs hash+status (json)', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'transfer(address,uint256)',
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      '1000',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_WRITE_RESULT.hash);
    expect(out.result.status).toBe('success');

    const core = await import('@giwa-io/core');
    expect(core.writeContract).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        signature: 'transfer(address,uint256)',
        args: ['0x70997970C51812dc3A010C7d01b50e0d17dc79C8', 1000n],
      }),
    );
  });

  it('outputs hash and status in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'transfer(address,uint256)',
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      '1000',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    ]);

    expect(spy).toHaveBeenCalledWith(expect.stringContaining('hash:'));
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('status:'));
  });

  it('passes --value as parseEther', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'deposit()',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
      '--value', '1.5',
    ]);

    const core = await import('@giwa-io/core');
    expect(core.writeContract).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        value: 1500000000000000000n,
      }),
    );
  });

  it('passes --value-wei as raw BigInt', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'deposit()',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
      '--value-wei', '999',
    ]);

    const core = await import('@giwa-io/core');
    expect(core.writeContract).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        value: 999n,
      }),
    );
  });

  it('errors when no private key provided', async () => {
    delete process.env.GIWA_PRIVATE_KEY;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'transfer(address,uint256)',
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      '1000',
    ]);

    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toMatch(/private key/i);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('throws error for invalid --abi JSON', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'transfer',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
      '--abi', 'not-valid-json{{{',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toMatch(/Invalid --abi JSON/);
  });

  it('calls writeContract with --auto-resolve flag', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'transfer',
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      '1000',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
      '--auto-resolve',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);

    const core = await import('@giwa-io/core');
    expect(core.writeContract).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        autoResolve: true,
        functionName: 'transfer',
      }),
    );
  });

  it('errors when both --value and --value-wei are provided', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'deposit()',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
      '--value', '1.0',
      '--value-wei', '1000000000000000000',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toMatch(/Cannot specify both/);
  });

  it('errors when --value-wei has invalid value', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'deposit()',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
      '--value-wei', 'not-a-number',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toMatch(/Invalid --value-wei/);
  });

  it('outputs blockNumber and gasUsed in JSON mode', async () => {
    const core = await import('@giwa-io/core');
    (core.writeContract as ReturnType<typeof vi.fn>).mockResolvedValue({
      hash: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      receipt: { status: 'success', blockNumber: 123456n, gasUsed: 50000n, transactionHash: '0xdeadbeef' },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'transfer(address,uint256)',
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      '1000',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.blockNumber).toBe('123456');
    expect(out.result.gasUsed).toBe('50000');
  });

  it('outputs human-readable format with printSuccess', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'transfer(address,uint256)',
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      '1000',
      '--key', '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    ]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('hash:');
    expect(output).toContain('status:');
    expect(output).toContain('blockNumber:');
    expect(output).toContain('gasUsed:');
  });

  it('resolves private key from GIWA_PRIVATE_KEY env var', async () => {
    process.env.GIWA_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'contract', 'write',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      'approve(address,uint256)',
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      '1000',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
  });
});
