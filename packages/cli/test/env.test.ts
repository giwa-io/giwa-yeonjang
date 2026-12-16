import { describe, it, expect, afterEach } from 'vitest';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { fileCoerce, resolveOption } from '../src/lib/env';

describe('fileCoerce', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'giwa-test-'));

  it('reads file content when value starts with @', () => {
    const file = join(tmp, 'key.txt');
    writeFileSync(file, '0xabc123\n');
    expect(fileCoerce(`@${file}`)).toBe('0xabc123');
    unlinkSync(file);
  });

  it('throws when referenced file is empty', () => {
    const file = join(tmp, 'empty.txt');
    writeFileSync(file, '   \n');
    expect(() => fileCoerce(`@${file}`)).toThrow('File is empty');
    unlinkSync(file);
  });

  it('throws when referenced file does not exist', () => {
    expect(() => fileCoerce('@/nonexistent/file.txt')).toThrow();
  });

  it('returns value unchanged when no @ prefix', () => {
    expect(fileCoerce('0xabc')).toBe('0xabc');
  });
});

describe('resolveOption', () => {
  const saved = process.env.GIWA_PRIVATE_KEY;

  afterEach(() => {
    if (saved === undefined) delete process.env.GIWA_PRIVATE_KEY;
    else process.env.GIWA_PRIVATE_KEY = saved;
  });

  it('returns flag value when provided', () => {
    process.env.GIWA_PRIVATE_KEY = 'env-value';
    expect(resolveOption('flag-value', 'GIWA_PRIVATE_KEY')).toBe('flag-value');
  });

  it('falls back to env var when flag is undefined', () => {
    process.env.GIWA_PRIVATE_KEY = 'env-value';
    expect(resolveOption(undefined, 'GIWA_PRIVATE_KEY')).toBe('env-value');
  });

  it('returns undefined when neither flag nor env is set', () => {
    delete process.env.GIWA_PRIVATE_KEY;
    expect(resolveOption(undefined, 'GIWA_PRIVATE_KEY')).toBeUndefined();
  });

  it('treats empty string env var as undefined', () => {
    process.env.GIWA_PRIVATE_KEY = '';
    expect(resolveOption(undefined, 'GIWA_PRIVATE_KEY')).toBeUndefined();
  });

  it('treats empty string flag as undefined', () => {
    expect(resolveOption('', 'GIWA_PRIVATE_KEY')).toBeUndefined();
  });

  it('reads from file when flag starts with @', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'giwa-test-'));
    const file = join(tmp, 'key.txt');
    writeFileSync(file, '0xsecret\n');
    expect(resolveOption(`@${file}`, 'GIWA_PRIVATE_KEY')).toBe('0xsecret');
    unlinkSync(file);
  });
});
