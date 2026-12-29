import { describe, it, expect, vi, afterEach } from 'vitest';
import { Command } from 'commander';

import { dojangCommand } from '../../src/commands/dojang';

const MOCK_ADDRESS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
// Mocked UPBIT_KOREA attester id. resolveAttesterId imports DOJANG_ATTESTER_IDS
// for REAL (it is not mocked away), so the mock below MUST export this value.
const MOCK_UPBIT_ID = '0x' + 'ab'.repeat(32);
const MOCK_RAW_ATTESTER = '0x' + 'cd'.repeat(32);
const MOCK_CODE_HASH = '0x' + 'ef'.repeat(32);

vi.mock('@giwa-io/core', async (importOriginal) => {
  const { canonicalizeDomain } = await importOriginal<typeof import('@giwa-io/core')>();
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
    canonicalizeDomain,
    isVerifiedAddress: vi.fn(async () => true),
    getVerifiedBalance: vi.fn(async () => 1000000000000000000n),
    isVerifiedCode: vi.fn(async () => false),
    DOJANG_ATTESTER_IDS: { UPBIT_KOREA: '0x' + 'ab'.repeat(32), TESTNET_FAUCET: '0x' + 'fa'.repeat(32) },
    DOJANG_ATTESTER_NAMES: { upbit: '0x' + 'ab'.repeat(32), 'testnet-faucet': '0x' + 'fa'.repeat(32) },
    listDojangAttesters: vi.fn(async () => [
      {
        attesterId: '0x' + 'ab'.repeat(32),
        name: 'upbit',
        address: '0x09B170CA2A006081042992bCE7379B85a02149C6',
        dojangTypes: ['address', 'balance', 'balance-root'],
        registeredAtBlock: 19431287n,
        registeredAt: '2026-03-06T00:00:00Z',
      },
      {
        attesterId: '0x' + '35'.repeat(32),
        name: null,
        address: null,
        dojangTypes: [],
        registeredAtBlock: 100n,
        registeredAt: null,
      },
    ]),
    toTicker: vi.fn((_c: bigint) => 'ETH'),
    GIWAError,
    GIWAErrorCode: {
      DOJANG_QUERY_FAILED: 'DOJANG_QUERY_FAILED',
      DOJANG_ADDRESS_NOT_FOUND: 'DOJANG_ADDRESS_NOT_FOUND',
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
  program.addCommand(dojangCommand);
  return program;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('dojang verify command', () => {
  it('verifies an address in JSON mode and resolves the upbit attester id', async () => {
    const { isVerifiedAddress } = await import('@giwa-io/core') as {
      isVerifiedAddress: ReturnType<typeof vi.fn>;
    };
    isVerifiedAddress.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'verify', MOCK_ADDRESS,
      '--attester', 'upbit',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.verified).toBe(true);

    const callArgs = isVerifiedAddress.mock.calls[0][1];
    expect(callArgs.attesterId).toBe(MOCK_UPBIT_ID);
    expect(callArgs.address).toBe(MOCK_ADDRESS);
  });

  it('verifies an address in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'dojang', 'verify', MOCK_ADDRESS,
      '--attester', 'upbit',
    ]);

    const output = spy.mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain('verified');
    expect(output).toContain('true');
  });

  it('exits 1 with an Unknown attester error for a bogus name', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', 'dojang', 'verify', MOCK_ADDRESS,
      '--attester', 'bogus',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const output = [...spy.mock.calls, ...errSpy.mock.calls].map((c) => c[0]).join('\n');
    expect(output).toContain('Unknown attester');
  });

  it('passes a raw bytes32 attester id through unchanged', async () => {
    const { isVerifiedAddress } = await import('@giwa-io/core') as {
      isVerifiedAddress: ReturnType<typeof vi.fn>;
    };
    isVerifiedAddress.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'verify', MOCK_ADDRESS,
      '--attester', MOCK_RAW_ATTESTER,
    ]);

    const callArgs = isVerifiedAddress.mock.calls[0][1];
    expect(callArgs.attesterId).toBe(MOCK_RAW_ATTESTER);
    spy.mockRestore();
  });
});

describe('dojang balance command', () => {
  it('returns the verified balance as a serialized string in JSON mode', async () => {
    const { getVerifiedBalance } = await import('@giwa-io/core') as {
      getVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    getVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', '1700000000', '--attester', 'upbit',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.balance).toBe('1000000000000000000');
    expect(typeof out.result.balance).toBe('string');
    // --json result carries coin + unit so agents can interpret the raw value.
    expect(out.result.coin).toBe('ETH');
    expect(out.result.unit).toBe('raw');
    // attester echoed back so the result is self-describing (parity with verify/code).
    expect(out.result.attester).toBe(MOCK_UPBIT_ID);

    const callArgs = getVerifiedBalance.mock.calls[0][1];
    expect(callArgs.coinType).toBe('ETH'); // string passthrough — not pre-encoded
    expect(callArgs.snapshotAt).toBe(1700000000n);
    expect(callArgs.attesterId).toBe(MOCK_UPBIT_ID);
  });

  it('shows the raw balance with a coinType label in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'dojang', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', '1700000000', '--attester', 'upbit',
    ]);

    const output = spy.mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain('(raw, coinType: ETH)');
    // attester line present (parity with verify/code human output).
    expect(output).toContain(`attester: ${MOCK_UPBIT_ID}`);
  });

  it('treats an all-digit coin as a raw uint256 coinType', async () => {
    const { getVerifiedBalance } = await import('@giwa-io/core') as {
      getVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    getVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'balance', MOCK_ADDRESS,
      '--coin', '12345', '--snapshot', '1700000000', '--attester', 'upbit',
    ]);

    const callArgs = getVerifiedBalance.mock.calls[0][1];
    expect(callArgs.coinType).toBe(12345n);
    spy.mockRestore();
  });

  it('exits 1 with a friendly error on a non-numeric --snapshot', async () => {
    const { getVerifiedBalance } = await import('@giwa-io/core') as {
      getVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    getVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', 'oops', '--attester', 'upbit',
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Invalid --snapshot');
    expect(getVerifiedBalance).not.toHaveBeenCalled();
  });
});

describe('dojang code command', () => {
  it('reports code verification status in JSON mode without canonicalizing the domain', async () => {
    const { isVerifiedCode } = await import('@giwa-io/core') as {
      isVerifiedCode: ReturnType<typeof vi.fn>;
    };
    isVerifiedCode.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'code',
      '--hash', MOCK_CODE_HASH, '--domain', 'Example.com', '--attester', 'upbit',
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.verified).toBe(false);

    const callArgs = isVerifiedCode.mock.calls[0][1];
    expect(callArgs.domain).toBe('Example.com'); // CLI does not canonicalize; SDK does
    expect(callArgs.codeHash).toBe(MOCK_CODE_HASH);
    expect(callArgs.attesterId).toBe(MOCK_UPBIT_ID);
  });

  it('reports code verification status in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'dojang', 'code',
      '--hash', MOCK_CODE_HASH, '--domain', ' Ex ample.COM ', '--attester', 'upbit',
    ]);

    const output = spy.mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain('verified');
    expect(output).toContain('false');
    expect(spy).toHaveBeenCalledWith('domain: example.com');
  });
});

describe('dojang verify --attester testnet-faucet', () => {
  it('resolves the testnet-faucet name to its published id', async () => {
    const { isVerifiedAddress } = await import('@giwa-io/core') as {
      isVerifiedAddress: ReturnType<typeof vi.fn>;
    };
    isVerifiedAddress.mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'verify', MOCK_ADDRESS, '--attester', 'testnet-faucet',
    ]);

    expect(isVerifiedAddress.mock.calls[0][1].attesterId).toBe('0x' + 'fa'.repeat(32));
  });
});

describe('dojang attesters command', () => {
  it('outputs the list as JSON with bigints stringified', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', '--json', 'dojang', 'attesters']);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result).toHaveLength(2);
    expect(out.result[0]).toMatchObject({ name: 'upbit', registeredAtBlock: '19431287' });
  });

  it('prints one block per attester in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'dojang', 'attesters']);

    const output = spy.mock.calls.map((c) => c[0] as string).join('\n');
    expect(output).toContain('name: upbit');
    expect(output).toContain('types: address, balance, balance-root');
    expect(output).toContain('name: (unnamed — pass the id)');
    expect(output).toContain('address: (unregistered)');
    expect(output).toContain('types: (none)');
  });

  it('says so when no attesters are registered', async () => {
    const { listDojangAttesters } = await import('@giwa-io/core') as {
      listDojangAttesters: ReturnType<typeof vi.fn>;
    };
    listDojangAttesters.mockResolvedValueOnce([]);
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'giwa', 'dojang', 'attesters']);
    expect(spy).toHaveBeenCalledWith('No attesters registered.');
  });
});
