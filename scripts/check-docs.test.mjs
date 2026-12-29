import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('nested docs resolve links and headings relative to the source file', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'check-docs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => writeFileSync(join(root, path), text);
  const check = () => spawnSync(process.execPath, ['scripts/check-docs.mjs'], {
    cwd: root, encoding: 'utf8',
  });

  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'packages/core'), { recursive: true });
  copyFileSync(new URL('./check-docs.mjs', import.meta.url), join(root, 'scripts/check-docs.mjs'));
  put('packages/core/package.json', JSON.stringify({ name: '@giwa-io/core', version: '1.0.0' }));
  put('LICENSE', 'example');
  put('packages/core/LICENSE', 'example');
  put('README.md', '## Packages\n@giwa-io/core\n## Architecture\nOverview');
  put('packages/core/README.md', '[Overview](../../README.md#architecture)');
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr);

  put('packages/core/README.md', '[Overview](/README.md#architecture)');
  const rootRelative = check();
  assert.equal(rootRelative.status, 0, rootRelative.stderr);

  // README.md exists at both levels, but only the root has this heading.
  put('packages/core/README.md', '[Overview](README.md#architecture)');
  const broken = check();
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /no matching heading in packages\/core\/README\.md/);
});
