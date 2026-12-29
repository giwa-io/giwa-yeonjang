import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

import { txCommand } from '../../src/commands/tx';

// Mock @giwa-io/core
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
      return { code: this.code, message: this.message };
    }
  }
  return {
    getTransaction: vi.fn(),
    diagnoseTransaction: vi.fn(),
    getExplorerApiUrl: vi.fn().mockReturnValue('https://sepolia-explorer.giwa.io/api/v2'),
    GIWAError,
    GIWAErrorCode: {
      TX_NOT_FOUND: 'TX_NOT_FOUND',
      DIAG_TX_PENDING: 'DIAG_TX_PENDING',
    },
  };
});

// Mock viem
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

const MOCK_SUCCESS_DIAGNOSIS = {
  hash: MOCK_TX_HASH,
  from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as `0x${string}`,
  to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as `0x${string}`,
  nonce: 0,
  valueWei: BigInt('0'),
  valueEth: '0',
  status: 'success' as const,
  blockNumber: BigInt(42),
  blockHash: '0xdef456' as `0x${string}`,
  timestamp: BigInt(1700000000),
  datetime: '2023-11-14T22:13:20.000Z',
  gasLimit: BigInt(100000),
  gasUsed: BigInt(21000),
  effectiveGasPrice: BigInt(1000000000),
  data: '0x' as `0x${string}`,
  decodedCall: null,
  logs: [],
  diagnosis: {
    failureType: null as null,
    reason: null as null,
    decodedError: null as null,
    gasAnalysis: {
      gasLimit: BigInt(100000),
      gasUsed: BigInt(21000),
      gasUsagePercent: 21.0,
      isOutOfGas: false,
      effectiveGasPrice: BigInt(1000000000),
      l1Fee: null as null,
      operatorFee: BigInt(0),
      totalCostWei: BigInt(21000000000000),
      totalCostEth: '0.000021',
    },
    trace: null as null,
    traceUnavailableReason: null as null,
    suggestion: 'Transaction succeeded.',
  },
};

const MOCK_REVERTED_DIAGNOSIS = {
  hash: MOCK_TX_HASH,
  from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as `0x${string}`,
  to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as `0x${string}`,
  nonce: 1,
  valueWei: BigInt('1000000000000000000'),
  valueEth: '1.0',
  status: 'reverted' as const,
  blockNumber: BigInt(43),
  blockHash: '0xdef789' as `0x${string}`,
  timestamp: BigInt(1700000100),
  datetime: '2023-11-14T22:15:00.000Z',
  gasLimit: BigInt(100000),
  gasUsed: BigInt(45231),
  effectiveGasPrice: BigInt(1500000000),
  data: '0xa9059cbb' as `0x${string}`,
  decodedCall: null,
  logs: [],
  diagnosis: {
    failureType: 'revert' as const,
    reason: 'Insufficient balance',
    decodedError: { errorName: 'Error', args: ['Insufficient balance'] },
    gasAnalysis: {
      gasLimit: BigInt(100000),
      gasUsed: BigInt(45231),
      gasUsagePercent: 45.23,
      isOutOfGas: false,
      effectiveGasPrice: BigInt(1500000000),
      l1Fee: BigInt(12000000000000),
      operatorFee: BigInt(0),
      totalCostWei: BigInt(67846500000000),
      totalCostEth: '0.000045',
    },
    trace: [
      {
        type: 'CALL',
        from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as `0x${string}`,
        to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as `0x${string}`,
        gasUsed: BigInt(42000),
        depth: 0,
      },
      {
        type: 'CALL',
        from: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as `0x${string}`,
        to: '0x1234567890123456789012345678901234567890' as `0x${string}`,
        gasUsed: BigInt(21000),
        depth: 1,
        error: 'Insufficient balance',
      },
    ],
    suggestion: "Contract reverted: 'Insufficient balance'. Verify caller permissions and input values.",
  },
};

function createProgram() {
  const program = new Command();
  program.exitOverride();
  program.option('--json', 'JSON output', false);
  program.addCommand(txCommand);
  return program;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('tx diagnose (human output - reverted)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('prints full diagnosis for reverted TX', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce(MOCK_REVERTED_DIAGNOSIS);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');

    // TX Summary
    expect(output).toContain('Transaction');
    expect(output).toContain(MOCK_TX_HASH);
    expect(output).toContain('reverted');

    // Diagnosis section
    expect(output).toContain('Diagnosis');
    expect(output).toContain('revert');
    expect(output).toContain('Insufficient balance');

    // Gas Analysis
    expect(output).toContain('Gas Analysis');
    expect(output).toContain('45231');
    expect(output).toContain('45.23%');

    // Trace
    expect(output).toContain('Execution Trace');
    expect(output).toContain('CALL');

    // Suggestion
    expect(output).toContain('Suggestion');
    expect(output).toContain('Contract reverted');
  });
});

describe('tx diagnose (human output - success)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('prints concise output for success TX', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce(MOCK_SUCCESS_DIAGNOSIS);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');

    // TX Summary
    expect(output).toContain('Transaction');
    expect(output).toContain('success');

    // Gas Analysis
    expect(output).toContain('Gas Analysis');
    expect(output).toContain('21000');

    // Success message
    expect(output).toContain('Transaction succeeded.');

    // Should NOT show Diagnosis or Trace sections
    expect(output).not.toContain('Diagnosis');
    expect(output).not.toContain('Execution Trace');
  });
});

describe('tx diagnose (JSON output)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('outputs { ok: true, result } with bigint values stringified', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce(MOCK_REVERTED_DIAGNOSIS);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync(['node', 'giwa', '--json', 'tx', 'diagnose', MOCK_TX_HASH]);

    expect(spy).toHaveBeenCalledTimes(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_TX_HASH);
    expect(out.result.diagnosis.failureType).toBe('revert');
    expect(out.result.diagnosis.reason).toBe('Insufficient balance');
    expect(out.result.diagnosis.suggestion).toContain('Contract reverted');
    // bigint fields serialized as strings
    expect(typeof out.result.diagnosis.gasAnalysis.gasLimit).toBe('string');
    expect(out.result.diagnosis.gasAnalysis.gasLimit).toBe('100000');
    expect(typeof out.result.diagnosis.gasAnalysis.gasUsed).toBe('string');
  });

  it('outputs indented JSON with --pretty flag', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce(MOCK_SUCCESS_DIAGNOSIS);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'tx', 'diagnose', MOCK_TX_HASH, '--pretty',
    ]);

    const raw = spy.mock.calls[0][0] as string;
    expect(raw).toContain('\n');
    const parsed = JSON.parse(raw);
    expect(parsed.ok).toBe(true);
    expect(parsed.result.diagnosis).toBeDefined();
  });
});

describe('tx diagnose (--abi flag)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('passes parsed ABI to diagnoseTransaction', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce(MOCK_SUCCESS_DIAGNOSIS);

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const testAbi = '[{"type":"error","name":"InsufficientBalance","inputs":[]}]';

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'tx', 'diagnose', MOCK_TX_HASH,
      '--abi', testAbi,
    ]);

    expect(diagnoseTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        hash: MOCK_TX_HASH,
        abi: JSON.parse(testAbi),
      }),
    );

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
  });

  it('throws error for invalid --abi JSON', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'tx', 'diagnose', MOCK_TX_HASH,
      '--abi', 'not-valid-json{{{',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toMatch(/Invalid --abi JSON/);
  });
});

describe('tx diagnose (diag-display branch coverage)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('shows ⏳ pending status', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_SUCCESS_DIAGNOSIS,
      status: 'pending' as const,
      diagnosis: { ...MOCK_SUCCESS_DIAGNOSIS.diagnosis, failureType: null as null },
    });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('pending');
  });

  it('shows (contract creation) when to is null', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_SUCCESS_DIAGNOSIS,
      to: null as unknown as `0x${string}`,
    });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('contract creation');
  });

  it.each([
    ['replay', true],
    ['trace', false],
  ] as const)('says where a %s reason came from only when it is a replay', async (reasonSource, shown) => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_REVERTED_DIAGNOSIS,
      diagnosis: { ...MOCK_REVERTED_DIAGNOSIS.diagnosis, reasonSource },
    });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output.includes('replay on the state after its block')).toBe(shown);
  });

  it('omits reason field when reason is null', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_REVERTED_DIAGNOSIS,
      diagnosis: {
        ...MOCK_REVERTED_DIAGNOSIS.diagnosis,
        reason: null as null,
        decodedError: null as null,
      },
    });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('Diagnosis');
    expect(output).not.toContain('reason:');
    expect(output).not.toContain('error:');
  });

  it('omits error field when decodedError is null', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_REVERTED_DIAGNOSIS,
      diagnosis: {
        ...MOCK_REVERTED_DIAGNOSIS.diagnosis,
        decodedError: null as null,
      },
    });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).not.toContain('error:');
  });

  it('handles decodedError with undefined args (no-arg custom error)', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_REVERTED_DIAGNOSIS,
      diagnosis: {
        ...MOCK_REVERTED_DIAGNOSIS.diagnosis,
        decodedError: { errorName: 'TransferProhibited', args: undefined },
      },
    });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('TransferProhibited()');
  });

  it('omits gas price field when effectiveGasPrice is null', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_SUCCESS_DIAGNOSIS,
      diagnosis: {
        ...MOCK_SUCCESS_DIAGNOSIS.diagnosis,
        gasAnalysis: {
          ...MOCK_SUCCESS_DIAGNOSIS.diagnosis.gasAnalysis,
          effectiveGasPrice: null as null,
        },
      },
    });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).not.toContain('gas price:');
  });

  it('skips trace section when trace is empty array', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_REVERTED_DIAGNOSIS,
      diagnosis: { ...MOCK_REVERTED_DIAGNOSIS.diagnosis, trace: [] },
    });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).not.toContain('Execution Trace');
  });
});

describe('tx diagnose (trace unavailable and operator fee)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  async function render(diagnosis: Record<string, unknown>) {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_REVERTED_DIAGNOSIS,
      diagnosis: { ...MOCK_REVERTED_DIAGNOSIS.diagnosis, ...diagnosis },
    } as never);
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    return spy.mock.calls.map((c) => c[0] as string).join('\n');
  }

  it('shows the nested revert reason alongside the generic trace error', async () => {
    const [root, child] = MOCK_REVERTED_DIAGNOSIS.diagnosis.trace;
    const output = await render({
      trace: [root, { ...child, error: 'execution reverted', revertReason: 'Allowance exceeded' }],
    });
    expect(output).toContain('revert: execution reverted');
    expect(output).toContain('Allowance exceeded');
  });

  it('tells the user to retry when the trace was rate limited', async () => {
    const output = await render({ trace: null, traceUnavailableReason: 'rate-limited' });
    expect(output).toContain('Execution Trace');
    expect(output).toContain('rate-limited debug_traceTransaction — retry in a moment');
  });

  it('tells the user to switch RPC when tracing is unsupported', async () => {
    const output = await render({ trace: null, traceUnavailableReason: 'unsupported' });
    expect(output).toContain('does not serve debug_traceTransaction');
  });

  it('reports a generic trace failure', async () => {
    const output = await render({ trace: null, traceUnavailableReason: 'failed' });
    expect(output).toContain('debug_traceTransaction failed');
  });

  it('prints nothing about the trace when none was needed', async () => {
    const output = await render({ trace: null, traceUnavailableReason: null });
    expect(output).not.toContain('Execution Trace');
  });

  it('shows a non-zero operator fee', async () => {
    const output = await render({
      gasAnalysis: { ...MOCK_REVERTED_DIAGNOSIS.diagnosis.gasAnalysis, operatorFee: BigInt(1_000_000_000_000) },
    });
    expect(output).toContain('operator fee');
    expect(output).toContain('0.000001 ETH');
  });

  it('hides a zero operator fee', async () => {
    const output = await render({});
    expect(output).not.toContain('operator fee');
  });

  it.each([
    ['operator fee', { operatorFee: null }],
    ['L1 data fee', { l1Fee: null }],
    ['L2 execution fee', { effectiveGasPrice: null }],
  ])('marks the total as a lower bound when the %s could not be read', async (part, missing) => {
    const output = await render({
      gasAnalysis: { ...MOCK_REVERTED_DIAGNOSIS.diagnosis.gasAnalysis, ...missing },
    });
    expect(output).toMatch(new RegExp(`total cost.*at least .* ETH \\(excludes ${part} — could not be read\\)`));
  });

  it('lists every component that could not be read', async () => {
    const output = await render({
      gasAnalysis: { ...MOCK_REVERTED_DIAGNOSIS.diagnosis.gasAnalysis, l1Fee: null, operatorFee: null },
    });
    expect(output).toContain('excludes L1 data fee, operator fee — could not be read');
  });

  it('shows a plain total when every component is known', async () => {
    const output = await render({});
    expect(output).not.toContain('at least');
    expect(output).not.toContain('excludes');
  });
});

describe('tx diagnose (display branches)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('shows function name when decodedCall is set', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_SUCCESS_DIAGNOSIS,
      decodedCall: { functionName: 'mint', args: [], inputs: [], selector: '0x1249c58b' },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('function');
    expect(output).toContain('mint');
  });

  it('shows OUT OF GAS when isOutOfGas is true', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_REVERTED_DIAGNOSIS,
      diagnosis: {
        ...MOCK_REVERTED_DIAGNOSIS.diagnosis,
        failureType: 'out-of-gas' as const,
        gasAnalysis: {
          ...MOCK_REVERTED_DIAGNOSIS.diagnosis.gasAnalysis,
          isOutOfGas: true,
          gasUsed: BigInt(99500),
          gasUsagePercent: 99.5,
        },
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('OUT OF GAS');
  });

  it('shows revertReason in trace when error field is absent', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_REVERTED_DIAGNOSIS,
      diagnosis: {
        ...MOCK_REVERTED_DIAGNOSIS.diagnosis,
        trace: [
          {
            type: 'CALL',
            from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as `0x${string}`,
            to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as `0x${string}`,
            gasUsed: BigInt(21000),
            depth: 0,
            revertReason: 'Unauthorized',
            // no error field
          },
        ],
      },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('Unauthorized');
  });

  it('shows overflow message when trace has more than 50 calls', async () => {
    const { diagnoseTransaction } = await import('@giwa-io/core');
    const manyTrace = Array.from({ length: 55 }, (_, i) => ({
      type: 'CALL',
      from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as `0x${string}`,
      to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as `0x${string}`,
      gasUsed: BigInt(1000),
      depth: i % 3,
    }));
    vi.mocked(diagnoseTransaction).mockResolvedValueOnce({
      ...MOCK_REVERTED_DIAGNOSIS,
      diagnosis: { ...MOCK_REVERTED_DIAGNOSIS.diagnosis, trace: manyTrace },
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'tx', 'diagnose', MOCK_TX_HASH]);
    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('more calls');
  });
});

describe('tx diagnose (error handling)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('handles DIAG_TX_PENDING error', async () => {
    const { diagnoseTransaction, GIWAError } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockRejectedValueOnce(
      new GIWAError({
        code: 'DIAG_TX_PENDING',
        message: 'Cannot diagnose a pending transaction. Wait for confirmation and retry.',
      }),
    );

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'tx', 'diagnose', MOCK_TX_HASH,
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('DIAG_TX_PENDING');
  });

  it('handles TX_NOT_FOUND error', async () => {
    const { diagnoseTransaction, GIWAError } = await import('@giwa-io/core');
    vi.mocked(diagnoseTransaction).mockRejectedValueOnce(
      new GIWAError({
        code: 'TX_NOT_FOUND',
        message: 'Transaction not found',
      }),
    );

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'tx', 'diagnose', MOCK_TX_HASH,
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe('TX_NOT_FOUND');
  });
});
