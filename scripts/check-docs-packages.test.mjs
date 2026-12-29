import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('a dotted package name cannot stand in for its workspace prefix', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'giwa-docs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of ['scripts/check-docs.mjs', 'README.md', 'AGENTS.md', 'SKILL.md', 'LICENSE', 'packages', 'references', 'example']) {
    cpSync(new URL(`../${path}`, import.meta.url), join(root, path), {
      recursive: true,
      filter: (src) => !/(?:^|[\\/])(?:node_modules|dist)$/.test(src),
    });
  }
  const readme = join(root, 'README.md');
  const text = readFileSync(readme, 'utf8');
  writeFileSync(readme, text.replace('| `@giwa-io/cli` |', '| `@giwa-io/cli.legacy` |'));
  const result = spawnSync(process.execPath, ['scripts/check-docs.mjs'], { cwd: root, encoding: 'utf8' });
  assert.match(result.stderr, /does not list workspace package "@giwa-io\/cli"/);
  assert.match(result.stderr, /lists "@giwa-io\/cli\.legacy"/);
  assert.equal(result.status, 1);
});
