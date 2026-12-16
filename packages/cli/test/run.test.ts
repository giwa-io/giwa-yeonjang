import { describe, it, expect, vi, beforeEach } from 'vitest';

import { runAction } from '../src/lib/run';

describe('runAction', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('runs fn normally on success', async () => {
    const fn = vi.fn().mockResolvedValue(undefined);
    await runAction(fn, { json: false });
    expect(fn).toHaveBeenCalled();
  });

  it('prints error JSON to stdout and exits on failure', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await runAction(async () => { throw new Error('boom'); }, { json: true });

    const output = JSON.parse(logSpy.mock.calls[0][0]);
    expect(output).toEqual({ ok: false, error: { code: 'CLI_UNKNOWN_ERROR', message: 'boom' } });
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('prints human error to stderr and exits on failure', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await runAction(async () => { throw new Error('boom'); }, { json: false });

    expect(errSpy).toHaveBeenCalledWith('Error [CLI_UNKNOWN_ERROR]: boom');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
