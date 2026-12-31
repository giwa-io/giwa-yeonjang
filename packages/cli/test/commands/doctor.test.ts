import { afterEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { doctorCommand } from '../../src/commands/doctor';
import { diagnoseNetwork } from '../../src/lib/doctor';

vi.mock('../../src/lib/doctor', () => ({ diagnoseNetwork: vi.fn() }));
function program() {
  return new Command().exitOverride().option('--json').addCommand(doctorCommand);
}
afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

describe('doctor command', () => {
  it('prints a healthy JSON report and passes explicit options', async () => {
    vi.mocked(diagnoseNetwork).mockResolvedValue({ healthy: true, chainId: 91342, checks: [] });
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    await program().parseAsync(['node', 'giwa', '--json', 'doctor', '--rpc', 'http://localhost', '--max-block-age', '120']);
    expect(JSON.parse(out.mock.calls[0][0]).ok).toBe(true);
    expect(diagnoseNetwork).toHaveBeenCalledWith(expect.objectContaining({ rpcUrl: 'http://localhost', maxBlockAge: 120 }));
  });
  it('prints every failure and sets a nonzero exit status', async () => {
    vi.mocked(diagnoseNetwork).mockResolvedValue({ healthy: false, chainId: 91342,
      checks: [{ name: 'rpc-chain', status: 'fail', message: 'Check RPC' }] });
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    await program().parseAsync(['node', 'giwa', 'doctor']);
    expect(out.mock.calls[0][0]).toContain('FAIL rpc-chain');
    expect(process.exitCode).toBe(1);
  });
  it('includes an unhealthy error and the full JSON report', async () => {
    vi.mocked(diagnoseNetwork).mockResolvedValue({ healthy: false, chainId: 91342, checks: [] });
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    await program().parseAsync(['node', 'giwa', '--json', 'doctor']);
    expect(JSON.parse(out.mock.calls[0][0])).toMatchObject({ ok: false, error: { code: 'DOCTOR_UNHEALTHY' }, result: { healthy: false } });
  });
  it.each([['--max-block-age', '0'], ['--max-block-age', '1.5'], ['--max-block-age', '999999'], ['--entry-point', 'bad']])('rejects invalid %s %s', async (flag, value) => {
    // Commander routes nested option errors to the child command.
    doctorCommand.exitOverride();
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await expect(program().parseAsync(['node', 'giwa', 'doctor', flag, value])).rejects.toThrow();
  });
  it('accepts an explicit EntryPoint and preconfirmation mode', async () => {
    vi.mocked(diagnoseNetwork).mockResolvedValue({ healthy: true, chainId: 91342, checks: [] });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const ep = '0x0000000000000000000000000000000000000001';
    await program().parseAsync(['node', 'giwa', 'doctor', '--entry-point', ep, '--preconf', '--bundler', 'http://localhost']);
    expect(diagnoseNetwork).toHaveBeenCalledWith(expect.objectContaining({ entryPoint: ep, bundlerUrl: 'http://localhost' }));
  });
});
