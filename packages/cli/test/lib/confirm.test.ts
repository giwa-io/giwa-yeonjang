import { describe, it, expect, vi, afterEach } from 'vitest';

// Mock node:readline so confirmPrompt never blocks on real stdin.
// `question(q, cb)` invokes cb with a controllable answer; `close()` is spied.
const questionMock = vi.fn<(q: string, cb: (answer: string) => void) => void>();
const closeMock = vi.fn();

vi.mock('node:readline', () => ({
  createInterface: vi.fn(() => ({
    question: questionMock,
    close: closeMock,
    once: vi.fn(),
  })),
}));

import { confirmPrompt } from '../../src/lib/confirm';

afterEach(() => {
  questionMock.mockReset();
  closeMock.mockReset();
});

describe('confirmPrompt', () => {
  it('returns true for "y"', async () => {
    questionMock.mockImplementation((_q, cb) => cb('y'));
    await expect(confirmPrompt('Proceed? (y/n)')).resolves.toBe(true);
  });

  it('returns true for "Y" (case-insensitive)', async () => {
    questionMock.mockImplementation((_q, cb) => cb('Y'));
    await expect(confirmPrompt('Proceed? (y/n)')).resolves.toBe(true);
  });

  it('returns true for "yes"', async () => {
    questionMock.mockImplementation((_q, cb) => cb('yes'));
    await expect(confirmPrompt('Proceed? (y/n)')).resolves.toBe(true);
  });

  it('returns true for "  Y  " (trimmed)', async () => {
    questionMock.mockImplementation((_q, cb) => cb('  Y  '));
    await expect(confirmPrompt('Proceed? (y/n)')).resolves.toBe(true);
  });

  it('returns false for "n"', async () => {
    questionMock.mockImplementation((_q, cb) => cb('n'));
    await expect(confirmPrompt('Proceed? (y/n)')).resolves.toBe(false);
  });

  it('returns false for an empty string', async () => {
    questionMock.mockImplementation((_q, cb) => cb(''));
    await expect(confirmPrompt('Proceed? (y/n)')).resolves.toBe(false);
  });

  it('returns false for any other input', async () => {
    questionMock.mockImplementation((_q, cb) => cb('maybe'));
    await expect(confirmPrompt('Proceed? (y/n)')).resolves.toBe(false);
  });

  it('closes the readline interface after reading a single line', async () => {
    questionMock.mockImplementation((_q, cb) => cb('y'));
    await confirmPrompt('Proceed? (y/n)');
    expect(questionMock).toHaveBeenCalledTimes(1);
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it('appends a trailing space to the question prompt', async () => {
    questionMock.mockImplementation((_q, cb) => cb('y'));
    await confirmPrompt('Proceed? (y/n)');
    expect(questionMock.mock.calls[0][0]).toBe('Proceed? (y/n) ');
  });
});
