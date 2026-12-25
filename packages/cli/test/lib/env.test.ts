import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';

import { fileCoerce, resolveOption } from '../../src/lib/env';

const created: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'giwa-env-test-'));
  created.push(dir);
  return dir;
}

afterEach(() => {
  while (created.length) {
    rmSync(created.pop()!, { recursive: true, force: true });
  }
  delete process.env.GIWA_TEST_VALUE;
});

describe('fileCoerce', () => {
  it('returns non-@ values unchanged', () => {
    expect(fileCoerce('0xabc')).toBe('0xabc');
    expect(fileCoerce('')).toBe('');
  });

  it('reads and trims file contents for @path', () => {
    const dir = tempDir();
    const file = join(dir, 'key.txt');
    writeFileSync(file, '  0xdeadbeef\n');

    expect(fileCoerce(`@${file}`)).toBe('0xdeadbeef');
  });

  it('rejects an empty file rather than returning an empty secret', () => {
    const dir = tempDir();
    const file = join(dir, 'empty.txt');
    writeFileSync(file, '   \n');

    expect(() => fileCoerce(`@${file}`)).toThrow(/File is empty/);
  });

  it('reports the filename on a missing file so the user can fix it', () => {
    const dir = tempDir();
    const missing = join(dir, 'nope.txt');

    expect(() => fileCoerce(`@${missing}`)).toThrow(/nope\.txt/);
    expect(() => fileCoerce(`@${missing}`)).toThrow(/ENOENT/);
  });

  it('abbreviates the home directory so the OS account name does not travel with the error', () => {
    // CLI errors get pasted into issues and logs. The filename is what makes the
    // error actionable; the account name in the absolute path is not.
    const home = homedir();
    const dir = join(home, `.giwa-env-test-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    created.push(dir);

    const missing = join(dir, 'nope.txt');
    let message = '';
    try {
      fileCoerce(`@${missing}`);
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).toContain(join('~', `.giwa-env-test-${process.pid}`, 'nope.txt'));
    expect(message).not.toContain(home);
    expect(message).toContain('nope.txt');
  });

  it('does not abbreviate a sibling directory that shares the home prefix', () => {
    // A bare startsWith would turn /Users/alice-backup into ~-backup, pointing the
    // user at a path that does not exist. The directory need not exist for this —
    // the error path is what is being checked.
    const sibling = `${homedir()}-backup/nope.txt`;

    let message = '';
    try {
      fileCoerce(`@${sibling}`);
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).not.toContain('~');
    expect(message).toContain('-backup');
    expect(message).toContain('nope.txt');
  });

  it('abbreviates the home directory itself', () => {
    let message = '';
    try {
      fileCoerce(`@${homedir()}`);
    } catch (err) {
      message = (err as Error).message;
    }
    // Reading a directory fails; the point is that the path renders as `~`.
    expect(message).toContain('~');
    expect(message).not.toContain(homedir());
  });

  it('preserves the original error as `cause` for debugging', () => {
    const dir = tempDir();
    try {
      fileCoerce(`@${join(dir, 'nope.txt')}`);
      expect.fail('should have thrown');
    } catch (err) {
      expect((err as Error).cause).toBeInstanceOf(Error);
    }
  });
});

describe('resolveOption', () => {
  it('prefers the flag over the environment variable', () => {
    process.env.GIWA_TEST_VALUE = 'from-env';
    expect(resolveOption('from-flag', 'GIWA_TEST_VALUE')).toBe('from-flag');
  });

  it('falls back to the environment variable when no flag is given', () => {
    process.env.GIWA_TEST_VALUE = 'from-env';
    expect(resolveOption(undefined, 'GIWA_TEST_VALUE')).toBe('from-env');
  });

  it('treats an empty environment variable as unset', () => {
    process.env.GIWA_TEST_VALUE = '';
    expect(resolveOption(undefined, 'GIWA_TEST_VALUE')).toBeUndefined();
  });

  it('resolves @file through the flag', () => {
    const dir = tempDir();
    const file = join(dir, 'key.txt');
    writeFileSync(file, '0xfromfile\n');

    expect(resolveOption(`@${file}`, 'GIWA_TEST_VALUE')).toBe('0xfromfile');
  });
});
