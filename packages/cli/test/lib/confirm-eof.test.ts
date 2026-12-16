import { describe, it, expect, vi, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

// Real readline, fake stdin: these cases are about how readline itself behaves
// at end of input, which a mocked interface cannot show.
import { confirmPrompt } from '../../src/lib/confirm';

function stdinWith(chunks: string[]) {
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from(chunks) as unknown as typeof process.stdin);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('confirmPrompt at end of input', () => {
  it('declines when stdin ends before an answer (Ctrl+D, empty pipe)', async () => {
    stdinWith([]);
    await expect(confirmPrompt('Proceed? (y/n)')).resolves.toBe(false);
  });

  it('declines a second prompt once the same stdin has ended, instead of hanging', async () => {
    // First answer "y", then the pipe closes before a second prompt (a command
    // that asks twice, e.g. after a detail it showed changed).
    const stream = Readable.from(['y\n']);
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stream as unknown as typeof process.stdin);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await expect(confirmPrompt('Proceed? (y/n)')).resolves.toBe(true);
    stream.resume(); // the pipe closes: drain to the end
    await finished(stream);
    expect(stream.readableEnded).toBe(true);

    const second = Promise.race([
      confirmPrompt('Proceed? (y/n)'),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 500)),
    ]);
    await expect(second).resolves.toBe(false);
  });

  it('still reads an answer that arrives before the end', async () => {
    stdinWith(['y\n']);
    await expect(confirmPrompt('Proceed? (y/n)')).resolves.toBe(true);
  });
});
