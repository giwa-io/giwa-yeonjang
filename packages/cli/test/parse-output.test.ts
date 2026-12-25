import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configureParseErrors } from '../src/lib/output';

describe('CLI argument errors', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  function cli() {
    const program = new Command('giwa').option('--json').exitOverride();
    const group = new Command('token').exitOverride();
    group.command('info <token>');
    program.addCommand(group);
    configureParseErrors(program);
    return program;
  }

  it.each([
    [['--json', 'typo'], 'unknown command'],
    [['--json', 'token', 'info'], 'missing required argument'],
    [['--json', 'token', 'info', '--typo'], 'unknown option'],
  ] as const)('prints one JSON error for %j', (args, message) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect(() => cli().parse([...args], { from: 'user' })).toThrow(message);
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(log.mock.calls[0][0])).toEqual({
      ok: false,
      error: { code: 'CLI_UNKNOWN_ERROR', message: expect.stringContaining(message) },
    });
    expect(err).not.toHaveBeenCalled();
  });

  it('keeps plain errors on stderr without --json', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect(() => cli().parse(['token', 'info'], { from: 'user' })).toThrow('missing required');
    expect(err).toHaveBeenCalledWith(expect.stringContaining('missing required'));
    expect(log).not.toHaveBeenCalled();
  });
});
