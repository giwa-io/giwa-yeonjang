import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The setup's checks of blocked requests, in a vitest of their own: a test that
 * swallows the guard's error fails, and a request outside the tests fails the
 * file once its cleanup has run.
 */
const FIXTURES = fileURLToPath(new URL('../../../test-support/fixtures/', import.meta.url));
const VITEST = fileURLToPath(new URL('../../../node_modules/vitest/vitest.mjs', import.meta.url));
/** The child run's limit, under each test's (TEST_LIMIT_MS). */
const CHILD_LIMIT_MS = 45_000;
const TEST_LIMIT_MS = 60_000;

type Report = { testResults: Array<{ name: string; status: string; message: string; assertionResults: Array<{ title: string; status: string; failureMessages: string[] }> }> };

function runFixture(file: string | string[], env: Record<string, string> = {}): Promise<{ code: number | null; report: Report; output: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  const output = join(dir, 'report.json');
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [VITEST, 'run', '--config', join(FIXTURES, 'vitest.config.ts'), '--reporter=json', `--outputFile=${output}`, ...[file].flat()], {
      cwd: FIXTURES,
      env: { ...process.env, ...env, CI: '1' },
      // Killed before the test's own limit, so a hung child does not outlive it;
      // the callback still runs and removes the report's directory.
      timeout: CHILD_LIMIT_MS,
      killSignal: 'SIGKILL',
    }, (error, stdout, stderr) => {
      try {
        // Killed at the limit (or by a signal): a failure of this test, whatever
        // the report says — the run did not end on its own.
        const { killed, signal } = (error ?? {}) as { killed?: boolean; signal?: string | null };
        if (killed || signal) throw new Error(`The fixture's vitest did not finish (${signal ?? 'killed'}).`);
        const report = JSON.parse(readFileSync(output, 'utf8')) as Report;
        resolve({ code: error ? (error as { code?: number }).code ?? 1 : 0, report, output: `${stdout}\n${stderr}` });
      } catch (readError) {
        reject(readError);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
}

describe('the network guard in a real vitest run', () => {
  it('fails the test that swallowed a blocked request, and only that one', async () => {
    const { code, report } = await runFixture('swallowed.fixture.ts');
    expect(code).not.toBe(0);
    const results = Object.fromEntries(report.testResults[0].assertionResults.map((r) => [r.title, r]));
    expect(results['swallows a blocked request'].status).toBe('failed');
    expect(results['swallows a blocked request'].failureMessages.join('\n')).toContain('This test tried to reach the network (blocked): https://example.com');
    expect(results['makes no request'].status).toBe('passed');
  }, TEST_LIMIT_MS);

  it("fails the test whose beforeEach cleanup made the request — that cleanup runs after the afterEach hooks", async () => {
    const { code, report } = await runFixture('each-cleanup.fixture.ts');
    expect(code).not.toBe(0);
    const results = Object.fromEntries(report.testResults[0].assertionResults.map((r) => [r.title, r]));
    expect(results['has a cleanup that makes a request'].status).toBe('failed');
    expect(results['has a cleanup that makes a request'].failureMessages.join('\n')).toContain('This test tried to reach the network (blocked)');
    expect(results['has a cleanup that makes none'].status).toBe('passed');
    expect(report.testResults[0].message ?? '').not.toContain('outside its tests');
  }, TEST_LIMIT_MS);

  it('keeps concurrent tests apart: the cleanup that made the request fails its own test', async () => {
    const { code, report } = await runFixture('concurrent.fixture.ts');
    expect(code).not.toBe(0);
    const results = Object.fromEntries(report.testResults[0].assertionResults.map((r) => [r.title, r]));
    expect(results.slow.status).toBe('failed');
    expect(results.slow.failureMessages.join('\n')).toContain('This test tried to reach the network (blocked)');
    expect(results.fast.status).toBe('passed');
    expect(report.testResults[0].message ?? '').not.toContain('outside its tests');
  }, TEST_LIMIT_MS);

  it("blames the file, not the next test, for a request in a nested suite's afterAll", async () => {
    const { code, report } = await runFixture('nested-after-all.fixture.ts');
    expect(code).not.toBe(0);
    expect(report.testResults[0].status).toBe('failed');
    expect(report.testResults[0].message).toContain('This file (outside its tests) tried to reach the network (blocked): https://example.com');
    expect(report.testResults[0].assertionResults.map((r) => [r.title, r.status])).toEqual([
      ['makes no request', 'passed'],
      ['runs after the nested suite and makes no request', 'passed'],
    ]);
  }, TEST_LIMIT_MS);

  // A file's own late request (after its last check) is covered in
  // network-guard.test.ts: in a child run nothing outlasts the file, so whether
  // its timer fires before the worker stops is up to the pool, not the guard.
  it.each([
    ['its test was checked (the test left a timer)', 'late-test.fixture.ts'],
  ])('fails the run for a request made after %s', async (_, fixture) => {
    // The tests pass their checks; the late request surfaces as an unhandled error.
    const { code, report, output } = await runFixture([fixture, '--reporter=default']);
    expect(report.testResults[0].assertionResults.every((r) => r.status === 'passed')).toBe(true);
    expect(code).not.toBe(0);
    expect(output).toContain('A request was blocked after its test or file had been checked: https://example.com');
  }, TEST_LIMIT_MS);

  it('gives each file a record of its own when files share the module state (--no-isolate)', async () => {
    // The first file closes its own record; the second file's test still has an open one.
    const { code, report } = await runFixture(['outside-tests.fixture.ts', 'swallowed.fixture.ts', '--no-isolate', '--maxWorkers=1', '--no-file-parallelism']);
    expect(code).not.toBe(0);
    const swallowed = report.testResults.find((r) => r.name.endsWith('swallowed.fixture.ts'))!;
    const results = Object.fromEntries(swallowed.assertionResults.map((r) => [r.title, r]));
    expect(results['swallows a blocked request'].failureMessages.join('\n')).toContain('This test tried to reach the network (blocked)');
    expect(results['makes no request'].status).toBe('passed');
  }, TEST_LIMIT_MS);

  it('fails the file on a request after its tests — after its cleanup has run', async () => {
    const marker = join(mkdtempSync(join(tmpdir(), 'guard-')), 'cleanup');
    try {
      const { code, report } = await runFixture('outside-tests.fixture.ts', { CLEANUP_MARKER: marker });
      expect(code).not.toBe(0);
      expect(report.testResults[0].status).toBe('failed');
      expect(report.testResults[0].message).toContain('This file (outside its tests) tried to reach the network (blocked): https://example.com');
      expect(report.testResults[0].assertionResults.map((r) => r.status)).toEqual(['passed']);
      expect(existsSync(marker)).toBe(true);
    } finally {
      rmSync(join(marker, '..'), { recursive: true, force: true });
    }
  }, TEST_LIMIT_MS);
});
