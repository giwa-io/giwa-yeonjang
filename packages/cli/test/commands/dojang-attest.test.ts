import { describe, it, expect, vi, afterEach } from 'vitest';
import { Command } from 'commander';

import { dojangCommand } from '../../src/commands/dojang';

const MOCK_ADDRESS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const MOCK_SIGNER_ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const MOCK_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const MOCK_HASH = '0x' + 'ff'.repeat(32);
const MOCK_CODE_HASH = '0x' + 'ef'.repeat(32);
const MOCK_SALT = '0x' + 'aa'.repeat(32);
const MOCK_PROOF_A = '0x' + '11'.repeat(32);
const MOCK_PROOF_B = '0x' + '22'.repeat(32);
// Mocked UPBIT_KOREA attester id. resolveAttesterId imports DOJANG_ATTESTER_IDS
// for REAL (it is not mocked away), so the mock below MUST export this value.
const MOCK_UPBIT_ID = '0x' + 'ab'.repeat(32);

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
      address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
      type: 'local',
    })),
    // Flashblocks: commands report whether the receipt's block is sealed.
    getReceiptInclusion: vi.fn(async () => 'preconfirmed'),
    createGIWAClient: vi.fn(({ account }: { account: unknown }) => ({
      account,
      address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
      chain: { name: 'GIWA Sepolia', id: 91342 },
    })),
    attestVerifiedAddress: vi.fn(async () => ({
      hash: '0x' + 'ff'.repeat(32),
      receipt: { status: 'success' },
    })),
    attestVerifiedBalance: vi.fn(async () => ({
      hash: '0x' + 'ff'.repeat(32),
      receipt: { status: 'success' },
    })),
    attestVerifiedCode: vi.fn(async () => ({
      hash: '0x' + 'ff'.repeat(32),
      receipt: { status: 'success' },
    })),
    // Read actions are still imported by dojang.ts — provide harmless stubs.
    isVerifiedAddress: vi.fn(async () => true),
    getVerifiedBalance: vi.fn(async () => 0n),
    isVerifiedCode: vi.fn(async () => false),
    toTicker: vi.fn(() => 'ETH'),
    DOJANG_ATTESTER_IDS: { UPBIT_KOREA: '0x' + 'ab'.repeat(32) },
    DOJANG_ATTESTER_NAMES: { upbit: '0x' + 'ab'.repeat(32) },
    GIWAError,
    GIWAErrorCode: {
      DOJANG_ATTEST_FAILED: 'DOJANG_ATTEST_FAILED',
    },
  };
});

// Controllable readline answer. Default 'y' so non-json prompt tests proceed.
const questionMock = vi.fn((_q: string, cb: (answer: string) => void) => cb('y'));
const closeMock = vi.fn();
vi.mock('node:readline', () => ({
  createInterface: vi.fn(() => ({ question: questionMock, close: closeMock, once: vi.fn() })),
}));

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

afterEach(() => {
  vi.restoreAllMocks();
  // Reset readline answer to the default 'y' for the next test.
  questionMock.mockReset();
  questionMock.mockImplementation((_q: string, cb: (answer: string) => void) => cb('y'));
  closeMock.mockReset();
});

describe('dojang attest address command', () => {
  it('attests an address in JSON mode without prompting', async () => {
    const { attestVerifiedAddress } = (await import('@giwa-io/core')) as {
      attestVerifiedAddress: ReturnType<typeof vi.fn>;
    };
    attestVerifiedAddress.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'address', MOCK_ADDRESS,
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_HASH);
    expect(out.result.status).toBe('success');

    const callArgs = attestVerifiedAddress.mock.calls[0][1];
    expect(callArgs.address).toBe(MOCK_ADDRESS);
    // The SDK checks the attester is registered to the signer before sending.
    expect(callArgs.attesterId).toBe(MOCK_UPBIT_ID);

    // --json mode must NOT prompt.
    expect(questionMock).not.toHaveBeenCalled();
  });

  it('skips the prompt with --yes in human mode', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'dojang', 'attest', 'address', MOCK_ADDRESS,
      '--attester', 'upbit', '--key', MOCK_KEY, '--yes',
    ]);

    const output = spy.mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain(MOCK_HASH);
    // --yes skips the prompt.
    expect(questionMock).not.toHaveBeenCalled();
  });

  it('aborts when the user answers "n" and does not call the SDK', async () => {
    const { attestVerifiedAddress } = (await import('@giwa-io/core')) as {
      attestVerifiedAddress: ReturnType<typeof vi.fn>;
    };
    attestVerifiedAddress.mockClear();
    questionMock.mockImplementation((_q: string, cb: (answer: string) => void) => cb('n'));
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'dojang', 'attest', 'address', MOCK_ADDRESS,
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    const output = spy.mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain('Aborted');
    expect(attestVerifiedAddress).not.toHaveBeenCalled();
    expect(questionMock).toHaveBeenCalled();
  });

  it('proceeds when the user answers "y" in human mode', async () => {
    const { attestVerifiedAddress } = (await import('@giwa-io/core')) as {
      attestVerifiedAddress: ReturnType<typeof vi.fn>;
    };
    attestVerifiedAddress.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'dojang', 'attest', 'address', MOCK_ADDRESS,
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    expect(questionMock).toHaveBeenCalled();
    expect(attestVerifiedAddress).toHaveBeenCalled();
    const output = spy.mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain(MOCK_HASH);
  });

  it('fails with process.exit(1) when no private key is provided', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'address', MOCK_ADDRESS,
      '--attester', 'upbit',
      // no --private-key, no GIWA_PRIVATE_KEY env
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Private key required');
  });

  it('fails with process.exit(1) when the private key has an invalid format', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'address', MOCK_ADDRESS,
      '--attester', 'upbit', '--key', '0xdeadbeef', // too short
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Invalid private key format');
  });

  it('forwards --expiration and --no-revocable to the SDK', async () => {
    const { attestVerifiedAddress } = (await import('@giwa-io/core')) as {
      attestVerifiedAddress: ReturnType<typeof vi.fn>;
    };
    attestVerifiedAddress.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'address', MOCK_ADDRESS,
      '--attester', 'upbit', '--key', MOCK_KEY,
      '--expiration', '1800000000', '--no-revocable',
    ]);

    const callArgs = attestVerifiedAddress.mock.calls[0][1];
    expect(callArgs.expirationTime).toBe(1800000000n);
    expect(callArgs.revocable).toBe(false);
    spy.mockRestore();
  });
});

describe('dojang attest code command', () => {
  it('attests code in JSON mode, passing the raw domain through', async () => {
    const { attestVerifiedCode } = (await import('@giwa-io/core')) as {
      attestVerifiedCode: ReturnType<typeof vi.fn>;
    };
    attestVerifiedCode.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'code',
      '--hash', MOCK_CODE_HASH, '--domain', 'Example.com',
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_HASH);

    const callArgs = attestVerifiedCode.mock.calls[0][1];
    expect(callArgs.domain).toBe('Example.com');
    expect(callArgs.codeHash).toBe(MOCK_CODE_HASH);
    expect(questionMock).not.toHaveBeenCalled();
  });

  it('forwards an explicit --recipient to the SDK', async () => {
    const { attestVerifiedCode } = (await import('@giwa-io/core')) as {
      attestVerifiedCode: ReturnType<typeof vi.fn>;
    };
    attestVerifiedCode.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'code',
      '--hash', MOCK_CODE_HASH, '--domain', 'example.com',
      '--recipient', MOCK_ADDRESS,
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    const callArgs = attestVerifiedCode.mock.calls[0][1];
    expect(callArgs.address).toBe(MOCK_ADDRESS);
    spy.mockRestore();
  });

  it('aborts the code attestation when the user answers "n"', async () => {
    const { attestVerifiedCode } = (await import('@giwa-io/core')) as {
      attestVerifiedCode: ReturnType<typeof vi.fn>;
    };
    attestVerifiedCode.mockClear();
    questionMock.mockImplementation((_q: string, cb: (answer: string) => void) => cb('n'));
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'dojang', 'attest', 'code',
      '--hash', MOCK_CODE_HASH, '--domain', 'example.com',
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    const output = spy.mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain('Aborted');
    expect(attestVerifiedCode).not.toHaveBeenCalled();
  });

  it('fails with process.exit(1) on a malformed --hash', async () => {
    const { attestVerifiedCode } = (await import('@giwa-io/core')) as {
      attestVerifiedCode: ReturnType<typeof vi.fn>;
    };
    attestVerifiedCode.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'code',
      '--hash', '0xtooshort', '--domain', 'example.com',
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Invalid --hash');
    expect(attestVerifiedCode).not.toHaveBeenCalled();
  });

  it('forwards --expiration to attestVerifiedCode', async () => {
    const { attestVerifiedCode } = (await import('@giwa-io/core')) as {
      attestVerifiedCode: ReturnType<typeof vi.fn>;
    };
    attestVerifiedCode.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'code',
      '--hash', MOCK_CODE_HASH, '--domain', 'example.com',
      '--attester', 'upbit', '--key', MOCK_KEY, '--expiration', '1800000000',
    ]);

    const callArgs = attestVerifiedCode.mock.calls[0][1];
    expect(callArgs.expirationTime).toBe(1800000000n);
    spy.mockRestore();
  });
});

describe('dojang attest balance command', () => {
  it('attests balance in JSON mode with parsed proofs/amount/coinType/attesterId', async () => {
    const { attestVerifiedBalance } = (await import('@giwa-io/core')) as {
      attestVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    attestVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', '1700000000',
      '--amount', '1000000000000000000', '--salt', MOCK_SALT,
      '--proofs', `${MOCK_PROOF_A},${MOCK_PROOF_B}`,
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(true);
    expect(out.result.hash).toBe(MOCK_HASH);

    const callArgs = attestVerifiedBalance.mock.calls[0][1];
    expect(callArgs.proofs).toHaveLength(2);
    expect(callArgs.proofs).toEqual([MOCK_PROOF_A, MOCK_PROOF_B]);
    expect(callArgs.amount).toBe(1000000000000000000n);
    expect(callArgs.attesterId).toBe(MOCK_UPBIT_ID);
    expect(callArgs.coinType).toBe('ETH');
    expect(callArgs.snapshotAt).toBe(1700000000n);
    expect(callArgs.salt).toBe(MOCK_SALT);
    expect(questionMock).not.toHaveBeenCalled();
  });

  it('fails with process.exit(1) on an invalid proof entry', async () => {
    const { attestVerifiedBalance } = (await import('@giwa-io/core')) as {
      attestVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    attestVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', '1700000000',
      '--amount', '1000000000000000000', '--salt', MOCK_SALT,
      '--proofs', '0xnotvalid',
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Invalid proof entry');
    expect(attestVerifiedBalance).not.toHaveBeenCalled();
  });

  it('aborts the balance attestation when the user answers "n"', async () => {
    const { attestVerifiedBalance } = (await import('@giwa-io/core')) as {
      attestVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    attestVerifiedBalance.mockClear();
    questionMock.mockImplementation((_q: string, cb: (answer: string) => void) => cb('n'));
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', 'dojang', 'attest', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', '1700000000',
      '--amount', '1000000000000000000', '--salt', MOCK_SALT,
      '--proofs', MOCK_PROOF_A,
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    const output = spy.mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain('Aborted');
    expect(attestVerifiedBalance).not.toHaveBeenCalled();
    // Single proof exercises the "1 entry" pluralization branch in the summary.
    expect(output).toContain('1 entry');
  });

  it('forwards --expiration to attestVerifiedBalance', async () => {
    const { attestVerifiedBalance } = (await import('@giwa-io/core')) as {
      attestVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    attestVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'balance', MOCK_ADDRESS,
      '--coin', '12345', '--snapshot', '1700000000',
      '--amount', '1000000000000000000', '--salt', MOCK_SALT,
      '--proofs', `${MOCK_PROOF_A},${MOCK_PROOF_B}`,
      '--expiration', '1800000000',
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    const callArgs = attestVerifiedBalance.mock.calls[0][1];
    expect(callArgs.expirationTime).toBe(1800000000n);
    expect(callArgs.coinType).toBe(12345n); // all-digit coin → raw uint256
    spy.mockRestore();
  });

  it('fails with process.exit(1) on a malformed --salt', async () => {
    const { attestVerifiedBalance } = (await import('@giwa-io/core')) as {
      attestVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    attestVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', '1700000000',
      '--amount', '1000000000000000000', '--salt', '0xtooshort',
      '--proofs', MOCK_PROOF_A,
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Invalid --salt');
    expect(attestVerifiedBalance).not.toHaveBeenCalled();
  });

  it('fails with a friendly error on a non-numeric --snapshot', async () => {
    const { attestVerifiedBalance } = (await import('@giwa-io/core')) as {
      attestVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    attestVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', 'not-a-number',
      '--amount', '1000000000000000000', '--salt', MOCK_SALT,
      '--proofs', MOCK_PROOF_A,
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Invalid --snapshot');
    expect(attestVerifiedBalance).not.toHaveBeenCalled();
  });

  it('parses --proofs from a JSON array string', async () => {
    const { attestVerifiedBalance } = (await import('@giwa-io/core')) as {
      attestVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    attestVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', '1700000000',
      '--amount', '1000000000000000000', '--salt', MOCK_SALT,
      '--proofs', JSON.stringify([MOCK_PROOF_A, MOCK_PROOF_B]),
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    const callArgs = attestVerifiedBalance.mock.calls[0][1];
    expect(callArgs.proofs).toEqual([MOCK_PROOF_A, MOCK_PROOF_B]);
    spy.mockRestore();
  });

  it('fails with process.exit(1) on malformed --proofs JSON', async () => {
    const { attestVerifiedBalance } = (await import('@giwa-io/core')) as {
      attestVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    attestVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', '1700000000',
      '--amount', '1000000000000000000', '--salt', MOCK_SALT,
      '--proofs', '[0xabc,', // broken JSON array
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    expect(exitSpy).toHaveBeenCalledWith(1);
    const out = JSON.parse(spy.mock.calls[0][0] as string);
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain('Invalid --proofs JSON');
    expect(attestVerifiedBalance).not.toHaveBeenCalled();
  });

  it('forwards --no-revocable to attestVerifiedBalance', async () => {
    const { attestVerifiedBalance } = (await import('@giwa-io/core')) as {
      attestVerifiedBalance: ReturnType<typeof vi.fn>;
    };
    attestVerifiedBalance.mockClear();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node', 'giwa', '--json', 'dojang', 'attest', 'balance', MOCK_ADDRESS,
      '--coin', 'ETH', '--snapshot', '1700000000',
      '--amount', '1000000000000000000', '--salt', MOCK_SALT,
      '--proofs', MOCK_PROOF_A, '--no-revocable',
      '--attester', 'upbit', '--key', MOCK_KEY,
    ]);

    const callArgs = attestVerifiedBalance.mock.calls[0][1];
    expect(callArgs.revocable).toBe(false);
    spy.mockRestore();
  });
});
