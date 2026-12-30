import { describe, it, expect, vi, afterEach } from 'vitest';
import { Command } from 'commander';

import { balanceCommand } from '../../src/commands/balance';

const MOCK_ADDRESS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const MOCK_TOKEN = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';

vi.mock('@giwa-io/core', () => {
  class GIWAError extends Error {
    code: string;
    details?: unknown;
    constructor(opts: { code: string; message: string; details?: unknown }) {
      super(opts.message);
      this.code = opts.code;
      this.details = opts.details;
    }
    toJSON() {
      return {
        code: this.code,
        message: this.message,
        ...(this.details !== undefined && { details: this.details }),
      };
    }
  }
  return {
    getBalance: vi.fn(async () => ({
      address: MOCK_ADDRESS,
      balance: 1500000000000000000n,
      formatted: '1.5',
    })),
    getTokenBalance: vi.fn(async () => ({
      address: MOCK_ADDRESS,
      token: MOCK_TOKEN,
      balance: 1000000n,
      formatted: '1',
      decimals: 6,
      symbol: 'USDC',
    })),
    searchTokens: vi.fn(async () => []),
    GIWAError,
    GIWAErrorCode: {
      BALANCE_INVALID_ADDRESS: 'BALANCE_INVALID_ADDRESS',
      BALANCE_FAILED: 'BALANCE_FAILED',
      TOKEN_SEARCH_FAILED: 'TOKEN_SEARCH_FAILED',
    },
  };
});

vi.mock('viem', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem')>();
  const mockPublicClient = {
    getBalance: vi.fn(),
    readContract: vi.fn(),
    extend: vi.fn(),
  };
  mockPublicClient.extend.mockReturnValue(mockPublicClient);
  return {
    ...actual,
    createPublicClient: vi.fn(() => mockPublicClient),
    http: vi.fn((url?: string) => ({ type: 'http', url })),
  };
});

vi.mock('viem/op-stack', () => ({
  publicActionsL2: vi.fn(() => (client: unknown) => client),
}));

function createProgram() {
  const program = new Command();
  program.exitOverride();
  program.option('--json', 'JSON output', false);
  program.addCommand(balanceCommand);
  return program;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('balance command', () => {
  it('shows ETH balance in JSON mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'balance', MOCK_ADDRESS,
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.formatted).toBe('1.5');
  });

  it('shows ETH balance in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'balance', MOCK_ADDRESS,
    ]);

    const output = spy.mock.calls.map(c => c[0]).join('\n');
    expect(output).toContain('1.5');
    expect(output).toContain('ETH');
  });

  it('shows ERC-20 balance with --token address', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'balance', MOCK_ADDRESS,
      '--token', MOCK_TOKEN,
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.symbol).toBe('USDC');
  });

  it('searches token by name when --token is not an address', async () => {
    const { searchTokens } = await import('@giwa-io/core');
    vi.mocked(searchTokens).mockResolvedValueOnce([
      {
        address: MOCK_TOKEN as `0x${string}`,
        name: 'USD Coin',
        symbol: 'USDC',
        decimals: 6,
        totalSupply: 1000000000000000n,
        formattedTotalSupply: '1000000000',
        holders: 12340,
      },
    ]);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'balance', MOCK_ADDRESS,
      '--token', 'usdc',
    ]);

    expect(searchTokens).toHaveBeenCalledWith(expect.anything(), { query: 'usdc' });
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
  });

  it('keeps ambiguous token matches on stderr when balance output is redirected', async () => {
    const { searchTokens } = await import('@giwa-io/core');
    vi.mocked(searchTokens).mockResolvedValueOnce([
      {
        address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as `0x${string}`,
        name: 'USD Coin', symbol: 'USDC', decimals: 6,
        totalSupply: 0n, formattedTotalSupply: '0',
        holders: 12340,
      },
      {
        address: '0xdAC17F958D2ee523a2206206994597C13D831ec7' as `0x${string}`,
        name: 'Tether USD', symbol: 'USDT', decimals: 6,
        totalSupply: 0n, formattedTotalSupply: '0',
        holders: 8920,
      },
    ]);

    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', 'balance', MOCK_ADDRESS, '--token', 'usd',
    ]);

    expect(stdout).not.toHaveBeenCalled();
    const output = stderr.mock.calls.map(c => c[0]).join('\n');
    expect(output).toContain('TOKEN_SEARCH_FAILED');
    expect(output).toContain('USDC');
    expect(output).toContain('USDT');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('shows ERC-20 balance with --token address in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'balance', MOCK_ADDRESS, '--token', MOCK_TOKEN,
    ]);

    const output = spy.mock.calls.map(c => c[0]).join('\n');
    expect(output).toContain('Token:');
    expect(output).toContain('USDC');
    expect(output).toContain('Balance:');
  });

  it('errors when no tokens match search', async () => {
    const { searchTokens } = await import('@giwa-io/core');
    vi.mocked(searchTokens).mockResolvedValueOnce([]);

    vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'balance', MOCK_ADDRESS, '--token', 'nonexistent',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('shows TOKEN_SEARCH_FAILED in JSON mode for multiple matches', async () => {
    const { searchTokens } = await import('@giwa-io/core');
    vi.mocked(searchTokens).mockResolvedValueOnce([
      {
        address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as `0x${string}`,
        name: 'USD Coin', symbol: 'USDC', decimals: 6,
        totalSupply: 0n, formattedTotalSupply: '0',
        holders: 100,
      },
      {
        address: '0xdAC17F958D2ee523a2206206994597C13D831ec7' as `0x${string}`,
        name: 'Tether USD', symbol: 'USDT', decimals: 6,
        totalSupply: 0n, formattedTotalSupply: '0',
        holders: 50,
      },
    ]);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'balance', MOCK_ADDRESS, '--token', 'usd',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('TOKEN_SEARCH_FAILED');
    expect(out.error.details.matches).toHaveLength(2);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('errors when no address provided', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      createProgram().parseAsync(['node', 'giwa', 'balance']),
    ).rejects.toThrow();
  });
});
