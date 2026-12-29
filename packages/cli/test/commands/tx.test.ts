import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

import { txCommand } from '../../src/commands/tx';

// Mock @giwa-io/core to avoid real network calls
vi.mock('@giwa-io/core', () => {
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
    getTransaction: vi.fn(),
    getExplorerApiUrl: vi.fn().mockReturnValue('https://sepolia-explorer.giwa.io/api/v2'),
    GIWAError,
    GIWAErrorCode: { TX_NOT_FOUND: 'TX_NOT_FOUND' },
  };
});

// Mock viem to avoid real HTTP calls
vi.mock('viem', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem')>();
  const mockPublicClient = {
    getTransaction: vi.fn(),
    getTransactionReceipt: vi.fn(),
    getBlock: vi.fn(),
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

const MOCK_TX_HASH = '0xabc123abc123abc123abc123abc123abc123abc123abc123abc123abc123abc1' as `0x${string}`;

const MOCK_TX_INFO = {
  hash: MOCK_TX_HASH,
  from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as `0x${string}`,
  to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as `0x${string}`,
  nonce: 0,
  valueWei: BigInt('1000000000000000000'),
  valueEth: '1.0',
  status: 'success' as const,
  inclusion: 'sealed' as const,
  blockNumber: BigInt(42),
  blockHash: '0xdef456' as `0x${string}`,
  timestamp: BigInt(1700000000),
  datetime: '2023-11-14T22:13:20.000Z',
  gasLimit: BigInt(21000),
  gasUsed: BigInt(21000),
  effectiveGasPrice: BigInt(1000000000),
  data: '0x' as `0x${string}`,
  decodedCall: null,
  logs: [],
};

function createProgram() {
  const program = new Command();
  program.exitOverride();
  program.option('--json', 'JSON output', false);
  program.addCommand(txCommand);
  return program;
}

describe('tx get (human output)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('prints human-readable transaction info to stdout', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(MOCK_TX_INFO);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const calls = spy.mock.calls.map((c) => c[0] as string);
    expect(calls.some((line) => line.includes('hash:'))).toBe(true);
    expect(calls.some((line) => line.includes(MOCK_TX_HASH))).toBe(true);
    expect(calls.some((line) => line.includes('from:'))).toBe(true);
    expect(calls.some((line) => line.includes('to:'))).toBe(true);
    expect(calls.some((line) => line.includes('value:'))).toBe(true);
    expect(calls.some((line) => line.includes('1.0 ETH'))).toBe(true);
    expect(calls.some((line) => line.includes('status:'))).toBe(true);
    expect(calls.some((line) => line.includes('success'))).toBe(true);
    expect(calls.some((line) => line.includes('block:'))).toBe(true);
    expect(calls.some((line) => line.includes('42'))).toBe(true);
  });

  it('prints decoded call info when decodedCall is present', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const infoWithDecoded = {
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'transfer',
        args: ['0xrecipient', BigInt(100)],
        inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }],
        selector: '0xa9059cbb' as `0x${string}`,
      },
    };
    vi.mocked(getTransaction).mockResolvedValueOnce(infoWithDecoded);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const calls = spy.mock.calls.map((c) => c[0] as string);
    expect(calls.some((line) => line.includes('function:'))).toBe(true);
    expect(calls.some((line) => line.includes('transfer'))).toBe(true);
    expect(calls.some((line) => line.includes('selector:'))).toBe(true);
  });
});

describe('tx get (json output)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('outputs bigint-safe JSON { ok: true, result } on success', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(MOCK_TX_INFO);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync(['node', 'giwa', '--json', 'tx', 'get', MOCK_TX_HASH]);

    expect(spy).toHaveBeenCalledTimes(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_TX_HASH);
    // bigint fields are serialized as strings
    expect(typeof out.result.valueWei).toBe('string');
    expect(out.result.valueWei).toBe('1000000000000000000');
    expect(typeof out.result.blockNumber).toBe('string');
    expect(out.result.blockNumber).toBe('42');
    expect(typeof out.result.gasUsed).toBe('string');
  });
});

describe('tx get (error handling)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls process.exit(1) and prints error when TX_NOT_FOUND', async () => {
    const { getTransaction, GIWAError } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockRejectedValueOnce(
      new GIWAError({ code: 'TX_NOT_FOUND', message: 'Transaction not found' }),
    );

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'tx', 'get', MOCK_TX_HASH,
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('TX_NOT_FOUND');
  });

  it('throws error for invalid --abi JSON string', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'tx', 'get', MOCK_TX_HASH,
      '--abi', 'not-valid-json{{{',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toMatch(/Invalid --abi JSON/);
  });

  it('rejects a malformed hash before reaching the RPC', async () => {
    // Passed through, a bad hash comes back as "Invalid parameters were provided
    // to the RPC method" — accurate but no help in spotting the typo.
    const { getTransaction } = await import('@giwa-io/core');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    for (const bad of ['0xdeadbeef', 'not-a-hash', `0x${'aa'.repeat(31)}`, `0x${'aa'.repeat(33)}`]) {
      logSpy.mockClear();
      vi.mocked(getTransaction).mockClear();

      await createProgram().parseAsync(['node', 'giwa', '--json', 'tx', 'get', bad]);

      const out = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(out.ok).toBe(false);
      expect(out.error.message).toMatch(/Invalid transaction hash/);
      // The RPC was never called.
      expect(getTransaction).not.toHaveBeenCalled();
    }

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('calls process.exit(1) on unknown error', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockRejectedValueOnce(new Error('Network failure'));

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'tx', 'get', MOCK_TX_HASH,
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('CLI_UNKNOWN_ERROR');
  });
});

// Restore stubbed globals (fetch) after each test globally
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('tx get (no private key required)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('succeeds without GIWA_PRIVATE_KEY set', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(MOCK_TX_INFO);

    const savedKey = process.env.GIWA_PRIVATE_KEY;
    delete process.env.GIWA_PRIVATE_KEY;

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync(['node', 'giwa', '--json', 'tx', 'get', MOCK_TX_HASH]);

    // Restore env
    if (savedKey !== undefined) process.env.GIWA_PRIVATE_KEY = savedKey;

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
  });
});

describe('tx get (--pretty JSON)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('outputs indented JSON with --json --pretty', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(MOCK_TX_INFO);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', '--json', 'tx', 'get', MOCK_TX_HASH, '--pretty']);

    const raw = spy.mock.calls[0][0] as string;
    expect(raw).toContain('\n');
    const parsed = JSON.parse(raw);
    expect(parsed.ok).toBe(true);
    expect(parsed.result.hash).toBe(MOCK_TX_HASH);
  });
});

describe('tx get (status display)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('shows ❌ reverted for reverted status', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({ ...MOCK_TX_INFO, status: 'reverted' as const });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('❌ reverted');
  });

  it('shows ⏳ pending for pending status', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      status: 'pending' as const,
      blockNumber: null,
      gasUsed: null,
      datetime: null,
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('⏳ pending');
    // pending blockNumber and gasUsed should show 'pending'
    expect(output.match(/pending/g)!.length).toBeGreaterThan(1);
  });

  it('marks a preconfirmed block as not sealed yet', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      inclusion: 'preconfirmed' as const,
      blockHash: null,
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('42 (preconfirmed — not sealed yet)');
  });

  it('shows a sealed block number without the preconfirmed note', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(MOCK_TX_INFO);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).not.toContain('preconfirmed');
  });

  it('shows (contract creation) when to is null', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({ ...MOCK_TX_INFO, to: null });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('(contract creation)');
  });
});

describe('tx get (formatArgValue branches)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  function makeInfoWithArgs(args: unknown[], inputs: { name: string; type: string }[]) {
    return {
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'testFn',
        args,
        inputs,
        selector: '0xdeadbeef' as `0x${string}`,
      },
    };
  }

  it('displays null arg as (none)', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(makeInfoWithArgs([null], [{ name: 'val', type: 'bytes' }]));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('(none)');
  });

  it('displays boolean arg', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(makeInfoWithArgs([true], [{ name: 'flag', type: 'bool' }]));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('true');
  });

  it('displays number arg', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(makeInfoWithArgs([99], [{ name: 'id', type: 'uint8' }]));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('99');
  });

  it('displays empty array arg as []', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(makeInfoWithArgs([[]], [{ name: 'ops', type: 'bytes[]' }]));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('[]');
  });

  it('displays non-empty array arg with bracket formatting', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(
      makeInfoWithArgs([['0xaaa', '0xbbb']], [{ name: 'addrs', type: 'address[]' }]),
    );

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('0xaaa');
    expect(output).toContain('0xbbb');
  });

  it('displays empty object arg as {}', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(makeInfoWithArgs([{}], [{ name: 'cfg', type: 'tuple' }]));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('{}');
  });

  it('displays object arg as structured block with key-value lines', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(
      makeInfoWithArgs([{ target: '0xabc', value: 1n }], [{ name: 'call', type: 'tuple' }]),
    );

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('target');
    expect(output).toContain('0xabc');
    expect(output).toContain('1');
  });

  it('displays undefined arg as (none)', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(
      makeInfoWithArgs([undefined], [{ name: 'val', type: 'bytes' }]),
    );

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('(none)');
  });

  it('uses [i] label when inputs array has fewer entries than args', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    // inputs has 1 entry, args has 2 → second arg uses [1] fallback
    vi.mocked(getTransaction).mockResolvedValueOnce(
      makeInfoWithArgs(['0xaddr', 100n], [{ name: 'to', type: 'address' }]),
    );

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('[1]');
  });
});

describe('tx get (handleOps rendering)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it.each([
    ['positional tuples', [['0xSender', 7n, '0x', '0xabcdef1234567890']]],
    ['mixed named and positional tuples', [
      { sender: '0xNamedSender', nonce: 8n, callData: '0xfeedface' },
      ['0xSender', 7n, '0x', '0xabcdef1234567890'],
    ]],
    ['null and primitive entries', [null, '0xSender', 7n]],
  ])('uses generic args for handleOps with %s', async (_label, ops) => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'handleOps',
        args: [ops, '0xBeneficiary'],
        inputs: [{ name: '', type: 'tuple[]' }, { name: '', type: 'address' }],
        selector: '0x765e827f',
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('args:');
    expect(output).toContain('[0]:');
    expect(output).toContain('[1]:');
    expect(output).toContain('0xSender');
    expect(output).toContain('7');
    expect(output).toContain('0xBeneficiary');
    expect(output).not.toContain('UserOp [');
    expect(output).not.toMatch(/sender:\s+\?/);
    if (_label !== 'null and primitive entries') {
      expect(output).toContain('0xabcdef1234567890');
    }
  });

  it('renders handleOps UserOp blocks with sender, nonce, callData, paymaster, beneficiary', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'handleOps',
        args: [
          [
            {
              sender: '0xSender0000000000000000000000000000000001',
              nonce: 7n,
              callData: '0xabcdef12345678abcdef',
              paymasterAndData: '0xPaymaster0000000000000000000000000000000001extra',
            },
          ],
          '0xBeneficiary000000000000000000000000000001',
        ],
        inputs: [{ name: 'ops', type: 'tuple[]' }, { name: 'beneficiary', type: 'address' }],
        selector: '0x1fad948c' as `0x${string}`,
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('user ops:');
    expect(output).toContain('UserOp [0]');
    expect(output).toContain('sender:');
    expect(output).toContain('nonce:');
    expect(output).toContain('callData:');
    expect(output).toContain('paymaster:');
    expect(output).toContain('beneficiary:');
  });

  it('skips callData display when callData is 0x', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'handleOps',
        args: [
          [{ sender: '0xSender', nonce: 0n, callData: '0x', paymasterAndData: '0x' }],
          null, // no beneficiary
        ],
        inputs: [],
        selector: '0x1fad948c' as `0x${string}`,
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('UserOp [0]');
    expect(output).not.toContain('callData:');
    expect(output).not.toContain('paymaster:');
    expect(output).not.toContain('beneficiary:');
  });
});

describe('tx get (decoded call - empty args)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('does not print args section when decodedCall has no args', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'doSomething',
        args: [],
        inputs: [],
        selector: '0xdeadbeef' as `0x${string}`,
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('doSomething');
    expect(output).not.toContain('args:');
  });
});

describe('tx get (extractTransfers edge cases)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('non-Transfer decoded event is not shown in transfers', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Approval',
          args: { owner: '0xfrom', spender: '0xto', value: 100n },
          address: '0x1111111111111111111111111111111111111111' as `0x${string}`,
          logIndex: 0,
        },
      ],
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).not.toContain('💸 Transfers');
  });

  it('Transfer args with _from/_to/_value keys (MKR-style)', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Transfer',
          args: { _from: '0xsender', _to: '0xreceiver', _value: 500n },
          address: '0x1111111111111111111111111111111111111111' as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers');
    expect(output).toContain('0xsender');
    expect(output).toContain('0xreceiver');
    expect(output).toContain('500');
  });

  it('Transfer with array-shaped args (positional [from, to, value])', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Transfer',
          args: ['0xArrayFrom', '0xArrayTo', 777n] as unknown as Record<string, unknown>,
          address: '0x1111111111111111111111111111111111111111' as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers');
    expect(output).toContain('0xArrayFrom');
    expect(output).toContain('0xArrayTo');
    expect(output).toContain('777');
  });

  it('Transfer with non-bigint string value converts via BigInt()', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Transfer',
          args: { from: '0xfrom', to: '0xto', amount: '12345' },
          address: '0x1111111111111111111111111111111111111111' as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers');
    expect(output).toContain('12345');
  });

  it('ETH transfer not shown when to is null (contract creation with value)', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      to: null, // contract creation
      valueWei: 1000000000000000000n, // 1 ETH, but no `to`
      logs: [],
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).not.toContain('💸 Transfers');
    expect(output).toContain('(contract creation)');
  });

  it('raw log with fewer than 3 topics is not detected as Transfer', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          topics: [
            ERC20_TRANSFER_TOPIC as `0x${string}`,
            `0x000000000000000000000000${'a'.repeat(40)}` as `0x${string}`,
            // missing 3rd topic
          ],
          data: '0x0000000000000000000000000000000000000000000000000000000000001000' as `0x${string}`,
          address: '0x1111111111111111111111111111111111111111' as `0x${string}`,
          logIndex: 0,
        },
      ],
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).not.toContain('💸 Transfers');
  });

  it('raw log without Transfer event topic is not detected as Transfer', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          topics: [
            '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef' as `0x${string}`,
            `0x000000000000000000000000${'a'.repeat(40)}` as `0x${string}`,
            `0x000000000000000000000000${'b'.repeat(40)}` as `0x${string}`,
          ],
          data: '0x' as `0x${string}`,
          address: '0x1111111111111111111111111111111111111111' as `0x${string}`,
          logIndex: 0,
        },
      ],
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).not.toContain('💸 Transfers');
  });
});

describe('tx get (handleOps edge cases)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('handleOps with string nonce (non-bigint path)', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'handleOps',
        args: [
          [{ sender: '0xSender', nonce: '42', callData: '0x', paymasterAndData: '0x' }],
          null,
        ],
        inputs: [],
        selector: '0x1fad948c' as `0x${string}`,
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('42');
  });

  it('uses generic args when handleOps entries have no named sender field', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'handleOps',
        args: [
          [{}], // empty op — all fields undefined
          null,
        ],
        inputs: [],
        selector: '0x1fad948c' as `0x${string}`,
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('args:');
    expect(output).not.toContain('UserOp [');
    expect(output).not.toContain('sender:');
    expect(output).not.toContain('callData:');
    expect(output).not.toContain('paymaster:');
  });

  it('handleOps with short callData (≤18 chars, no truncation)', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'handleOps',
        args: [
          [{
            sender: '0xSender',
            nonce: 1n,
            callData: '0xabcdef1234567890', // exactly 18 chars, no truncation
            paymasterAndData: '0x',
          }],
          null,
        ],
        inputs: [],
        selector: '0x1fad948c' as `0x${string}`,
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('callData:');
    expect(output).toContain('0xabcdef1234567890');
    // No truncation marker
    expect(output).not.toContain('…');
  });

  it('handleOps with undefined nonce shows ?', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'handleOps',
        args: [
          [{ sender: '0xS', nonce: undefined, callData: '0x', paymasterAndData: '0x' }],
          null,
        ],
        inputs: [],
        selector: '0x1fad948c' as `0x${string}`,
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('nonce:');
    expect(output).toMatch(/nonce:\s+\?/);
  });
});

describe('tx get (arg display edge cases)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  function makeInfoWithArgs(args: unknown[], inputs: { name: string; type: string }[]) {
    return {
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'testFn',
        args,
        inputs,
        selector: '0xdeadbeef' as `0x${string}`,
      },
    };
  }

  it('uses [i] fallback when input name is empty string', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    // Inputs present but name is '' (falsy) → falls back to [0]
    vi.mocked(getTransaction).mockResolvedValueOnce(
      makeInfoWithArgs(['0xaddr'], [{ name: '', type: 'address' }]),
    );

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('[0]');
  });

  it('decodedCall.args as null does not crash (early return)', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      decodedCall: {
        functionName: 'noArgs',
        args: null as unknown as readonly unknown[],
        inputs: [],
        selector: '0xdeadbeef' as `0x${string}`,
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('noArgs');
    expect(output).not.toContain('args:');
  });

  it('formats symbol type arg via String() fallback', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce(
      makeInfoWithArgs([Symbol('test')], [{ name: 'sym', type: 'bytes32' }]),
    );

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('Symbol(test)');
  });
});

const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

describe('tx get (Transfers section)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('shows ETH transfer when valueWei > 0', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO, // valueWei = 1 ETH already
      logs: [],
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers');
    expect(output).toContain('1.0 ETH');
  });

  it('shows decoded ERC-20 Transfer log in Transfers section', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const TOKEN_ADDR = '0x1234567890123456789012345678901234567890';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Transfer',
          args: { from: '0xfrom', to: '0xto', value: 500000n },
          address: TOKEN_ADDR as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers');
    expect(output).toContain('ERC-20');
  });

  it('shows raw ERC-20 Transfer log (by topic detection)', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const TOKEN_ADDR = '0xabcdef1234567890abcdef1234567890abcdef12';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          topics: [
            ERC20_TRANSFER_TOPIC as `0x${string}`,
            `0x000000000000000000000000${'a'.repeat(40)}` as `0x${string}`,
            `0x000000000000000000000000${'b'.repeat(40)}` as `0x${string}`,
          ],
          data: '0x0000000000000000000000000000000000000000000000000000000000002710' as `0x${string}`,
          address: TOKEN_ADDR as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers');
    expect(output).toContain('ERC-20');
  });

  it('formats ERC-20 amount with symbol when resolveTokenInfo succeeds', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const TOKEN_ADDR = '0x1111111111111111111111111111111111111111';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Transfer',
          args: { from: '0xfrom', to: '0xto', value: 1000000n },
          address: TOKEN_ADDR as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ symbol: 'USDC', decimals: 6 }),
    }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers');
    expect(output).toContain('USDC');
    // formatUnits(1000000n, 6) = '1' (viem omits trailing zeros)
    expect(output).toContain('1 USDC');
  });

  it('formats ERC-20 amount with decimals-as-string from Blockscout', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const TOKEN_ADDR = '0x2222222222222222222222222222222222222222';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Transfer',
          args: { from: '0xfrom', to: '0xto', value: 1000000000000000000n },
          address: TOKEN_ADDR as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ symbol: 'WETH', decimals: '18' }), // decimals as string
    }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers');
    expect(output).toContain('WETH');
  });

  it('falls back to raw amount when token has no symbol', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const TOKEN_ADDR = '0x3333333333333333333333333333333333333333';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Transfer',
          args: { from: '0xfrom', to: '0xto', value: 999n },
          address: TOKEN_ADDR as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    // returns ok but no symbol field
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ name: 'SomeToken' }),
    }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers');
    expect(output).toContain('999'); // raw amount as fallback
  });

  it('handles resolveTokenInfo fetch error gracefully (shows raw amount)', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const TOKEN_ADDR = '0x5555555555555555555555555555555555555555';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Transfer',
          args: { from: '0xfrom', to: '0xto', value: 42n },
          address: TOKEN_ADDR as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    // fetch throws a network error → resolveTokenInfo catch → returns null
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network error')));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers');
    expect(output).toContain('42'); // raw fallback amount
  });

  it('uses default 18 decimals when token info has no decimals field', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const TOKEN_ADDR = '0x6666666666666666666666666666666666666666';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Transfer',
          args: { from: '0xfrom', to: '0xto', value: 1000000000000000000n },
          address: TOKEN_ADDR as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    // decimals field missing → defaults to 18
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ symbol: 'TKNA' }), // no decimals
    }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('TKNA');
    expect(output).toContain('1 TKNA'); // formatUnits(1e18, 18) = '1'
  });

  it('uses 18 when decimals string is not a valid number (NaN)', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const TOKEN_ADDR = '0x7777777777777777777777777777777777777777';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          eventName: 'Transfer',
          args: { from: '0xfrom', to: '0xto', value: 1000000000000000000n },
          address: TOKEN_ADDR as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    // decimals is a non-numeric string → parseInt → NaN → defaults to 18
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ symbol: 'TKNB', decimals: 'invalid' }),
    }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('TKNB');
  });

  it('shows raw ERC-20 transfer amount when data is 0x', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const TOKEN_ADDR = '0x8888888888888888888888888888888888888888';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: [
        {
          topics: [
            ERC20_TRANSFER_TOPIC as `0x${string}`,
            `0x000000000000000000000000${'a'.repeat(40)}` as `0x${string}`,
            `0x000000000000000000000000${'b'.repeat(40)}` as `0x${string}`,
          ],
          data: '0x' as `0x${string}`, // empty data → rawAmount = 0n
          address: TOKEN_ADDR as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('ERC-20');
    expect(output).toContain('0'); // rawAmount = 0n
  });

  it('shows logs: 0 when info.logs is null', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      valueWei: 0n,
      logs: null as unknown as [],
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('logs: 0');
  });

  it('shows multiple transfers with separator between them', async () => {
    const { getTransaction } = await import('@giwa-io/core');
    const TOKEN_ADDR = '0x4444444444444444444444444444444444444444';
    vi.mocked(getTransaction).mockResolvedValueOnce({
      ...MOCK_TX_INFO,
      // ETH transfer + ERC-20 → 2 transfers
      logs: [
        {
          eventName: 'Transfer',
          args: { from: '0xfrom', to: '0xto', value: 100n },
          address: TOKEN_ADDR as `0x${string}`,
          logIndex: 0,
        },
      ],
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'get', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('💸 Transfers (2)');
  });
});

describe('tx get --preconf', () => {
  const savedPreconf = process.env.GIWA_PRECONF;
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => {
    if (savedPreconf === undefined) delete process.env.GIWA_PRECONF;
    else process.env.GIWA_PRECONF = savedPreconf;
  });

  async function chainUsed(argv: string[]) {
    const { getTransaction } = await import('@giwa-io/core');
    const { createPublicClient } = await import('viem');
    vi.mocked(getTransaction).mockResolvedValueOnce(MOCK_TX_INFO);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', ...argv]);
    const opts = vi.mocked(createPublicClient).mock.calls.at(-1)![0] as {
      chain: { id: number; rpcUrls: { default: { http: string[] } } };
    };
    return opts.chain;
  }

  it('uses the Flashblocks chain and endpoint with --preconf', async () => {
    const chain = await chainUsed(['tx', 'get', MOCK_TX_HASH, '--preconf']);
    expect(chain.id).toBe(91342);
    expect(chain.rpcUrls.default.http[0]).toBe('https://sepolia-rpc-flashblocks.giwa.io');
  });

  it('honours GIWA_PRECONF=1 without the flag', async () => {
    process.env.GIWA_PRECONF = '1';
    const chain = await chainUsed(['tx', 'get', MOCK_TX_HASH]);
    expect(chain.rpcUrls.default.http[0]).toBe('https://sepolia-rpc-flashblocks.giwa.io');
  });

  it('uses the standard endpoint by default', async () => {
    delete process.env.GIWA_PRECONF;
    const chain = await chainUsed(['tx', 'get', MOCK_TX_HASH]);
    expect(chain.rpcUrls.default.http[0]).toBe('https://sepolia-rpc.giwa.io');
  });
});
