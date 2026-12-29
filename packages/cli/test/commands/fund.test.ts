import { describe, it, expect, vi, afterEach } from 'vitest';
import { Command } from 'commander';
import { keccak256, toHex, formatUnits } from 'viem';

import { fundCommand } from '../../src/commands/fund';

const MOCK_HASH = '0x' + 'ff'.repeat(32);
const MOCK_HUMAN_WALLET = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const MOCK_AGENT_ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const MOCK_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const MOCK_POLICY_ID = keccak256(toHex('test-policy'));
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const MOCK_PRICE_FEED = '0xE94c9f9A1893f23be38A5C0394E46Ac05e8a5f8C';

function mockPolicy(overrides = {}) {
  return {
    enabled: true,
    agentWallet: MOCK_AGENT_ADDR,
    token: ZERO_ADDRESS,
    perTxCapE8: 100000000n,
    periodCapE8: 10000000000n,
    period: 86400,
    validAfter: 0,
    validUntil: 2000000000,
    maxOracleAge: 3600,
    oracleMode: 0,
    priceFeed: MOCK_PRICE_FEED,
    recipientFixedToAgent: true,
    emergencyStopped: false,
    ...overrides,
  };
}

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
    createLocalAccount: vi.fn(() => ({
      address: MOCK_AGENT_ADDR,
      type: 'local',
    })),
    // Flashblocks: commands report whether the receipt's block is sealed.
    getReceiptInclusion: vi.fn(async () => 'preconfirmed'),
    createGIWAClient: vi.fn(({ account }: { account: unknown }) => ({
      account,
      address: MOCK_AGENT_ADDR,
    })),
    toGIWASmartAccount: vi.fn(async () => ({
      address: MOCK_AGENT_ADDR,
      type: 'smart',
    })),
    fundAgent: vi.fn(async () => ({
      hash: MOCK_HASH,
      policyId: MOCK_POLICY_ID,
      amount: 1000000000000000n,
      receipt: { status: 'success' },
    })),
    getPolicy: vi.fn(async () => mockPolicy()),
    getRemainingBudget: vi.fn(async () => ({
      periodCapE8: 10000000000n,
      usedE8: 2500000000n,
      remainingE8: 7500000000n,
      policy: mockPolicy(),
    })),
    GIWAError,
    GIWAErrorCode: {
      FUNDING_POLICY_INACTIVE: 'FUNDING_POLICY_INACTIVE',
      FUNDING_POLICY_NOT_FOUND: 'FUNDING_POLICY_NOT_FOUND',
      FUNDING_REQUEST_FAILED: 'FUNDING_REQUEST_FAILED',
      FUNDING_DELEGATION_MISSING: 'FUNDING_DELEGATION_MISSING',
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

vi.mock('viem/chains', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem/chains')>();
  return { ...actual };
});

vi.mock('viem/op-stack', () => ({
  publicActionsL2: vi.fn(() => (client: unknown) => client),
}));

function createProgram() {
  const program = new Command();
  program.exitOverride();
  program.option('--json', 'JSON output', false);
  program.addCommand(fundCommand);
  return program;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('fund request command', () => {
  it('should execute fund request in EOA mode (JSON)', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'request',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
      '--amount', '0.001',
      '--key', MOCK_KEY,
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_HASH);
    expect(out.result.status).toBe('success');
  });

  it('should execute fund request in 4337 mode with --factory and --bundler-url', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    // The UserOperation's own key, reported next to the bundle transaction's hash.
    const USER_OP_HASH = '0x' + '9a'.repeat(32);
    const { fundAgent: fundAgentMock } = await import('@giwa-io/core') as { fundAgent: ReturnType<typeof vi.fn> };
    fundAgentMock.mockResolvedValueOnce({
      hash: MOCK_HASH, userOpHash: USER_OP_HASH, receipt: { status: 'success', blockHash: '0x' + 'bb'.repeat(32) },
      policyId: '0x' + '00'.repeat(32), amount: 1000n,
    });

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'request',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
      '--amount', '0.001',
      '--key', MOCK_KEY,
      '--factory', '0x0000009925094d7a6f423F313eDe85906E0A3312',
      '--bundler-url', 'https://bundler.example.com',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_HASH);
    expect(out.result.userOpHash).toBe(USER_OP_HASH);
  });

  it('should use custom --recipient when provided', async () => {
    const { fundAgent: fundAgentMock } = await import('@giwa-io/core') as { fundAgent: ReturnType<typeof vi.fn> };
    fundAgentMock.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const customRecipient = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65';

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'request',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
      '--amount', '0.001',
      '--key', MOCK_KEY,
      '--recipient', customRecipient,
    ]);

    const callArgs = fundAgentMock.mock.calls[0][2];
    expect(callArgs.recipient).toBe(customRecipient);
    spy.mockRestore();
  });

  it('should use custom --max-notional and --deadline', async () => {
    const { fundAgent: fundAgentMock } = await import('@giwa-io/core') as { fundAgent: ReturnType<typeof vi.fn> };
    fundAgentMock.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'request',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
      '--amount', '0.001',
      '--key', MOCK_KEY,
      '--max-notional', '50000000',
      '--deadline', '600',
    ]);

    const callArgs = fundAgentMock.mock.calls[0][2];
    expect(callArgs.maxNotionalE8).toBe(50000000n);
    spy.mockRestore();
  });

  it('should execute fund request in EOA mode (human readable output)', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'fund', 'request',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
      '--amount', '0.001',
      '--key', MOCK_KEY,
    ]);

    const output = spy.mock.calls.map(c => c[0]).join('\n');
    expect(output).toContain(MOCK_HASH);
  });

  it('should resolve hex policyId directly', async () => {
    const { fundAgent: fundAgentMock } = await import('@giwa-io/core') as { fundAgent: ReturnType<typeof vi.fn> };
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'request',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', MOCK_POLICY_ID,
      '--amount', '0.01',
      '--key', MOCK_KEY,
    ]);

    expect(fundAgentMock).toHaveBeenCalled();
    const callArgs = fundAgentMock.mock.calls[0][2];
    expect(callArgs.policyId).toBe(MOCK_POLICY_ID);
    spy.mockRestore();
  });

  it('should hash non-hex policyId with keccak256', async () => {
    const { fundAgent: fundAgentMock } = await import('@giwa-io/core') as { fundAgent: ReturnType<typeof vi.fn> };
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'request',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
      '--amount', '0.01',
      '--key', MOCK_KEY,
    ]);

    const callArgs = fundAgentMock.mock.calls[0][2];
    expect(callArgs.policyId).toBe(keccak256(toHex('test-policy')));
    spy.mockRestore();
  });

  it('should fail without private key', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'request',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
      '--amount', '0.001',
      // no --key, and GIWA_PRIVATE_KEY is unset
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Private key required');
  });

  it('should fail when --policy-id is an invalid hex string', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'request',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', '0xdeadbeef', // too short, not 64 hex chars
      '--amount', '0.001',
      '--key', MOCK_KEY,
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Invalid policy ID');
  });

  it('should fail when --factory is provided without --bundler-url', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'request',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
      '--amount', '0.001',
      '--key', MOCK_KEY,
      '--factory', '0x0000009925094d7a6f423F313eDe85906E0A3312',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('--bundler-url');
  });
});

describe('fund policy command', () => {
  it('should display policy in JSON mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'policy',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result).toBeDefined();
    expect(out.result.enabled).toBe(true);
    expect(out.result.agentWallet).toBe(MOCK_AGENT_ADDR);
  });

  it('should display policy in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'fund', 'policy',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
    ]);

    const output = spy.mock.calls.map(c => c[0]).join('\n');
    expect(output).toContain('Enabled');
    expect(output).toContain('true');
    expect(output).toContain('Agent Wallet');
    expect(output).toContain(MOCK_AGENT_ADDR);
  });

  it('shows Unix seconds for uint48 timestamps outside the Date range', async () => {
    const { getPolicy } = await import('@giwa-io/core') as { getPolicy: ReturnType<typeof vi.fn> };
    getPolicy.mockResolvedValueOnce(mockPolicy({ validUntil: 2 ** 48 - 1 }));
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'fund', 'policy',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
    ]);

    const output = spy.mock.calls.map(c => c[0]).join('\n');
    expect(output).toMatch(/Valid After:\s+\(no restriction\)/);
    expect(output).toMatch(/Valid Until:\s+281474976710655 \(Unix seconds\)/);
  });

  it('should resolve hex policyId for policy command', async () => {
    const { getPolicy: getPolicyMock } = await import('@giwa-io/core') as { getPolicy: ReturnType<typeof vi.fn> };
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'policy',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', MOCK_POLICY_ID,
    ]);

    const callArgs = getPolicyMock.mock.calls[0][1];
    expect(callArgs.policyId).toBe(MOCK_POLICY_ID);
    spy.mockRestore();
  });
});

describe('fund budget command', () => {
  it('should display budget in JSON mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'fund', 'budget',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.remainingE8).toBeDefined();
  });

  it('should display budget in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'fund', 'budget',
      '--human-wallet', MOCK_HUMAN_WALLET,
      '--policy-id', 'test-policy',
    ]);

    const output = spy.mock.calls.map(c => c[0]).join('\n');
    expect(output).toContain('Period Cap');
    expect(output).toContain('Used');
    expect(output).toContain('Remaining');
    expect(output).toContain(formatUnits(7500000000n, 8));
  });
});
