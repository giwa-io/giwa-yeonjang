import { describe, it, expect, vi, afterEach } from 'vitest';
import { Command } from 'commander';

import { tokenCommand } from '../../src/commands/token';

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
    getTokenInfo: vi.fn(async () => ({
      address: MOCK_TOKEN,
      name: 'USD Coin',
      symbol: 'USDC',
      decimals: 6,
      totalSupply: 1000000000000000n,
      formattedTotalSupply: '1000000000',
    })),
    searchTokens: vi.fn(async () => []),
    GIWAError,
    GIWAErrorCode: {
      TOKEN_INVALID_ADDRESS: 'TOKEN_INVALID_ADDRESS',
      TOKEN_INFO_FAILED: 'TOKEN_INFO_FAILED',
      TOKEN_SEARCH_FAILED: 'TOKEN_SEARCH_FAILED',
    },
  };
});

vi.mock('viem', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem')>();
  const mockPublicClient = {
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
  program.addCommand(tokenCommand);
  return program;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('token info command', () => {
  it('shows token info by address in JSON mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'token', 'info', MOCK_TOKEN,
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.symbol).toBe('USDC');
    expect(out.result.name).toBe('USD Coin');
  });

  it('shows token info by address in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'token', 'info', MOCK_TOKEN,
    ]);

    const output = spy.mock.calls.map(c => c[0]).join('\n');
    expect(output).toContain('USDC');
    expect(output).toContain('USD Coin');
    expect(output).toContain('6');
  });

  it('searches by name and shows single result via getTokenInfo', async () => {
    const { searchTokens } = await import('@giwa-io/core');
    vi.mocked(searchTokens).mockResolvedValueOnce([
      {
        address: MOCK_TOKEN as `0x${string}`,
        name: 'USD Coin', symbol: 'USDC', decimals: 6,
        totalSupply: 1000000000000000n, formattedTotalSupply: '1000000000',
        holders: 12340,
      },
    ]);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'token', 'info', 'usdc',
    ]);

    expect(searchTokens).toHaveBeenCalledWith(expect.anything(), { query: 'usdc' });
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.symbol).toBe('USDC');
  });

  it('searches by name and shows single result in human mode', async () => {
    const { searchTokens } = await import('@giwa-io/core');
    vi.mocked(searchTokens).mockResolvedValueOnce([
      {
        address: MOCK_TOKEN as `0x${string}`,
        name: 'USD Coin', symbol: 'USDC', decimals: 6,
        totalSupply: 1000000000000000n, formattedTotalSupply: '1000000000',
        holders: 12340,
      },
    ]);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'giwa', 'token', 'info', 'usdc',
    ]);

    const output = spy.mock.calls.map(c => c[0]).join('\n');
    expect(output).toContain('USDC');
    expect(output).toContain('USD Coin');
  });

  it('shows table when multiple search results', async () => {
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

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    await createProgram().parseAsync([
      'node', 'giwa', 'token', 'info', 'usd',
    ]);

    const output = spy.mock.calls.map(c => c[0]).join('\n');
    expect(output).toContain('USDC');
    expect(output).toContain('USDT');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('errors when no tokens match search', async () => {
    const { searchTokens } = await import('@giwa-io/core');
    vi.mocked(searchTokens).mockResolvedValueOnce([]);

    vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'token', 'info', 'nonexistent',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('shows TOKEN_SEARCH_FAILED in JSON mode for no matches', async () => {
    const { searchTokens } = await import('@giwa-io/core');
    vi.mocked(searchTokens).mockResolvedValueOnce([]);
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'token', 'info', 'nonexistent',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('TOKEN_SEARCH_FAILED');
    expect(out.error.message).toBe('No tokens found matching "nonexistent".');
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
      'node', 'giwa', '--json', 'token', 'info', 'usd',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('TOKEN_SEARCH_FAILED');
    expect(out.error.details.matches).toHaveLength(2);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('errors when no token name/address provided', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      createProgram().parseAsync(['node', 'giwa', 'token', 'info']),
    ).rejects.toThrow();
  });
});
