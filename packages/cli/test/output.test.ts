import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GIWAError, GIWAErrorCode } from '@giwa-io/core';

import { printSuccess, printError } from '../src/lib/output';

describe('printSuccess', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('prints JSON when json=true', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    printSuccess({ address: '0xABC' }, true);
    expect(spy).toHaveBeenCalledWith(
      JSON.stringify({ ok: true, result: { address: '0xABC' } }),
    );
  });

  it('prints key-value pairs when json=false', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    printSuccess({ address: '0xABC', hash: '0x123' }, false);
    expect(spy).toHaveBeenCalledWith('address: 0xABC');
    expect(spy).toHaveBeenCalledWith('hash: 0x123');
  });
});

describe('printError', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('prints GIWAError JSON to stdout', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = new GIWAError({ code: GIWAErrorCode.TRANSFER_INVALID_ADDRESS, message: 'bad' });
    printError(err, true);
    expect(spy).toHaveBeenCalledWith(
      JSON.stringify({ ok: false, error: { code: 'TRANSFER_INVALID_ADDRESS', message: 'bad' } }),
    );
  });

  it('prints GIWAError as human text to stderr', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = new GIWAError({ code: GIWAErrorCode.TRANSFER_INVALID_ADDRESS, message: 'bad' });
    printError(err, false);
    expect(spy).toHaveBeenCalledWith('Error [TRANSFER_INVALID_ADDRESS]: bad');
  });

  it('wraps unknown error as CLI_UNKNOWN_ERROR (json to stdout)', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    printError('boom', true);
    expect(spy).toHaveBeenCalledWith(
      JSON.stringify({ ok: false, error: { code: 'CLI_UNKNOWN_ERROR', message: 'boom' } }),
    );
  });

  it('extracts Error.message for CLI_UNKNOWN_ERROR', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    printError(new Error('oops'), false);
    expect(spy).toHaveBeenCalledWith('Error [CLI_UNKNOWN_ERROR]: oops');
  });
});
