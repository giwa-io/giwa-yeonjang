/**
 * Documentation consistency checks.
 *
 * The README makes concrete, checkable claims about the codebase (runtime
 * dependencies, links, anchors, the package list). Those claims silently rot as
 * the code changes, and a docs-only PR passes lint and tests without anyone
 * noticing. This script fails CI when a claim no longer matches the repository.
 *
 * Run with: pnpm check:docs
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Documents whose links, anchors and version claims are checked.
 *
 * Everything a published reader can reach: the root entry points, the package
 * READMEs that ship to npm, the reference material they link to, and the example.
 */
const CHECKED_DOCS = [
  'README.md',
  'SKILL.md',
  'AGENTS.md',
  'packages/core/README.md',
  'packages/cli/README.md',
  'references/cli-commands.md',
  'references/error-codes.md',
  'example/passkey-smart-account/README.md',
];

/** @type {string[]} */
const failures = [];

/** @param {string} message */
function fail(message) {
  failures.push(message);
}

/** @param {string} relPath */
function read(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

/** @param {string} relPath */
function readJson(relPath) {
  return JSON.parse(read(relPath));
}

/**
 * Strip fenced code blocks so shell comments (`# Check balance`) are not mistaken
 * for markdown headings.
 *
 * Blanks the lines rather than dropping them: checkVersionConsistency reports the
 * line it found a violation on, and a dropped line would shift every number after
 * it. The line-count assertion below keeps that contract enforced rather than
 * merely documented.
 *
 * Follows CommonMark fence rules: a fence is closed only by a fence of the same
 * character that is at least as long as the opener. Without that, a 3-backtick
 * example nested inside a 4-backtick block would be read as the closing fence and
 * the rest of the block would leak back into the document.
 *
 * @param {string} src
 */
function stripFencedCode(src) {
  /** @type {{ char: string, length: number } | null} */
  let openFence = null;

  const lines = src.split('\n');
  const stripped = lines.map((line) => {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);

    if (!match) return openFence ? '' : line;

    const marker = match[1];
    const char = marker[0];
    const length = marker.length;

    if (!openFence) {
      // An opening fence may carry an info string (```bash).
      openFence = { char, length };
      return '';
    }

    // Only a same-character fence at least as long as the opener closes it.
    if (char === openFence.char && length >= openFence.length) {
      openFence = null;
    }

    return '';
  });

  // Line-for-line, or the reported line numbers silently drift. Checked on the
  // returned string, not the intermediate array, so any later transform that
  // drops lines is caught too.
  const result = stripped.join('\n');
  if (result.split('\n').length !== lines.length) {
    throw new Error(
      `stripFencedCode changed the line count (${lines.length} -> ` +
        `${result.split('\n').length}). It must blank fenced lines, not drop them, ` +
        `or reported line numbers are wrong.`,
    );
  }

  return result;
}

/**
 * Convert a markdown heading to its GitHub anchor slug.
 * @param {string} heading
 */
function toAnchor(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-');
}

/**
 * Collect the anchor slugs a markdown file actually exposes.
 * @param {string} relPath
 */
function anchorsOf(relPath) {
  const src = stripFencedCode(read(relPath));
  return new Set([...src.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => toAnchor(m[1])));
}

/**
 * Every markdown link in a document, with the fenced code blocks removed so
 * example snippets are not treated as real links.
 *
 * @param {string} relPath
 */
function linksOf(relPath) {
  const src = stripFencedCode(read(relPath));
  return [...src.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1].trim());
}

/**
 * Workspace package manifests discovered from disk, not hard-coded.
 *
 * Scope: `packages/` only. `pnpm-workspace.yaml` also declares `example/*`, but those
 * are `private: true` and never published, so version drift and LICENSE drift do not
 * apply to them. If a publishable package is ever added outside `packages/`, checks 5
 * and 6 will silently skip it — widen this function then.
 */
function workspaceManifests() {
  const packagesDir = join(ROOT, 'packages');
  if (!existsSync(packagesDir)) return [];

  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => existsSync(join(packagesDir, entry.name, 'package.json')))
    .map((entry) => ({ dir: entry.name, manifest: readJson(`packages/${entry.name}/package.json`) }));
}

/** Names of the workspace packages under packages/. */
function workspacePackages() {
  return workspaceManifests()
    .map(({ manifest }) => manifest.name)
    .filter((name) => typeof name === 'string');
}

// ── Check 1: every runtime dependency of @giwa-io/core is named in the README ──
//
// The Architecture section states which runtime dependencies the SDK has. Adding
// a dependency without updating that sentence makes the claim false. The Packages
// table describes the same thing in one line, so it is checked for the inverse
// failure: a stale "only X" claim that contradicts the Architecture section.
function checkCoreRuntimeDependencies() {
  const deps = Object.keys(readJson('packages/core/package.json').dependencies ?? {});
  const readme = read('README.md');

  // Only inspect the Architecture section — mentioning a dependency in a code
  // example elsewhere should not satisfy the architecture claim.
  const section = readme.split(/^## Architecture$/m)[1]?.split(/^## /m)[0] ?? '';
  if (!section) {
    fail('README.md: "## Architecture" section not found — cannot verify dependency claims.');
    return;
  }

  for (const dep of deps) {
    if (!section.includes(dep)) {
      fail(
        `README.md Architecture section does not mention runtime dependency "${dep}" ` +
          `of @giwa-io/core. Update the dependency sentence or drop the dependency.`,
      );
    }
  }

  // An exclusivity claim ("viem only", "only viem") is false as soon as a second
  // runtime dependency exists, and it is easy to leave behind when the prose above
  // is updated. Hyphens are not word characters, so `\b` would also match the
  // "only" inside "read-only" or "client-only"; exclude hyphen-joined words.
  if (deps.length > 1) {
    const packagesSection = readme.split(/^## Packages$/m)[1]?.split(/^## /m)[0] ?? '';
    const exclusivity = /(?<![\w-])(only|solely)(?![\w-])/i;

    for (const line of packagesSection.split('\n')) {
      if (!line.includes('@giwa-io/core')) continue;
      if (exclusivity.test(line)) {
        fail(
          `README.md Packages section claims @giwa-io/core depends on a single package, ` +
            `but it has ${deps.length} runtime dependencies (${deps.join(', ')}). ` +
            `Remove the exclusivity wording.`,
        );
      }
    }
  }
}

// Markdown paths use forward slashes even on Windows.
function linkPath(doc, filePart) {
  if (filePart.startsWith('/')) return posix.normalize(filePart).slice(1);
  return filePart ? posix.join(posix.dirname(doc), filePart) : doc;
}

// ── Check 2: relative links point at files that exist ──
//
// The Documentation sitemap is a table of links. A renamed or deleted target
// turns it into a dead end, which is exactly the failure a sitemap must not have.
function checkRelativeLinks() {
  for (const doc of CHECKED_DOCS) {
    if (!existsSync(join(ROOT, doc))) continue;

    for (const target of linksOf(doc)) {
      if (/^(https?:|mailto:|#)/.test(target)) continue;

      const [filePart] = target.split('#');
      if (!filePart) continue;

      if (!existsSync(join(ROOT, linkPath(doc, filePart)))) {
        fail(`${doc}: link target "${target}" does not exist.`);
      }
    }
  }
}

// ── Check 3: anchors resolve to a real heading, same-file and cross-file ──
//
// Renaming a heading breaks "#architecture" and "other.md#dojang" alike, without
// breaking anything a compiler would notice.
function checkAnchors() {
  /** @type {Map<string, Set<string>>} */
  const anchorCache = new Map();

  /** @param {string} relPath */
  const anchorsFor = (relPath) => {
    if (!anchorCache.has(relPath)) anchorCache.set(relPath, anchorsOf(relPath));
    return anchorCache.get(relPath);
  };

  for (const doc of CHECKED_DOCS) {
    if (!existsSync(join(ROOT, doc))) continue;

    for (const target of linksOf(doc)) {
      if (/^(https?:|mailto:)/.test(target)) continue;
      if (!target.includes('#')) continue;

      const [filePart, rawAnchor] = target.split('#');
      const anchor = (rawAnchor ?? '').trim().toLowerCase();
      if (!anchor) continue;

      // Same-document link ("#architecture") vs cross-file ("other.md#dojang").
      const targetDoc = linkPath(doc, filePart);

      // Missing files are reported by checkRelativeLinks; don't double-report.
      if (!existsSync(join(ROOT, targetDoc))) continue;

      // Only markdown files expose heading anchors.
      if (!targetDoc.endsWith('.md')) continue;

      if (!anchorsFor(targetDoc).has(anchor)) {
        const where = filePart ? `"${target}"` : `"#${anchor}"`;
        fail(`${doc}: link ${where} has no matching heading in ${targetDoc}.`);
      }
    }
  }
}

// ── Check 4: the packages listed in the README are the real ones ──
//
// A removed package lingering in the docs sends readers looking for something
// that is not there; a new package missing from them stays invisible.
function checkPackagesTable() {
  const readme = read('README.md');
  const section = readme.split(/^## Packages$/m)[1]?.split(/^## /m)[0] ?? '';
  if (!section) {
    fail('README.md: "## Packages" section not found — cannot verify the package list.');
    return;
  }

  const packages = workspacePackages();

  for (const name of packages) {
    if (!section.includes(name)) {
      fail(`README.md Packages section does not list workspace package "${name}".`);
    }
  }

  // Catch the reverse case: a package named in the docs that no longer exists.
  // Matches any scoped name rather than hard-coding ours, so a scope change cannot
  // silently turn the check off.
  for (const match of section.matchAll(/`(@[\w-]+\/[\w-]+)`/g)) {
    if (!packages.includes(match[1])) {
      fail(
        `README.md Packages section lists "${match[1]}", which is not a workspace ` +
          `package. Remove it or restore the package.`,
      );
    }
  }
}

// ── Check 5: versions stay in one place ──
//
// The published packages are released together, and a version pinned into prose
// goes stale at the next release without anything failing. `giwa --version` is
// injected from packages/cli/package.json at build time, so the manifests are the
// single source of truth and the docs must not restate them.
function checkVersionConsistency() {
  const versions = new Map();

  // Discovered from disk, so a package added later is covered without editing
  // this list. Private packages are excluded: example/ is not published, and a
  // future internal package should not be forced to match the release version.
  for (const { dir, manifest } of workspaceManifests()) {
    if (manifest.private === true) continue;

    const label = manifest.name ?? `packages/${dir}`;

    // A publishable package with no version is a release problem, not something
    // to skip: npm needs it, and skipping would hide the package from the
    // alignment check below.
    if (typeof manifest.version !== 'string' || manifest.version === '') {
      fail(`packages/${dir}/package.json is publishable but declares no version ("${label}").`);
      continue;
    }

    versions.set(label, manifest.version);
  }

  if (versions.size === 0) {
    fail('No publishable workspace package declares a version — cannot verify release alignment.');
    return;
  }

  const distinct = new Set(versions.values());
  if (distinct.size > 1) {
    const listed = [...versions].map(([name, v]) => `${name}@${v}`).join(', ');
    fail(`Published packages are released together but their versions differ: ${listed}.`);
  }

  // A hard-coded version in the docs is stale the moment a release happens.
  // Scoped to the docs a published reader sees.

  // Find version literals first, then exclude the legitimate ones. Keying off the
  // word "version" missed the sentences that matter most -- "The first public
  // release is 9.9.9." states the release without ever saying "version".
  //
  // The trailing guard rejects a longer dotted run (so 1.2.3.4 and IP-like
  // strings do not match) but must still allow a sentence-ending period, hence
  // `\.\d` rather than `\.`.
  const versionLiteral = /(?<![\w.])v?\d+\.\d+\.\d+(?![\w]|\.\d)/g;

  /**
   * Contexts where a version number is not a claim about this release. Each is
   * anchored at the end so it can be tested against the text leading up to a
   * single match rather than the whole line.
   */
  const legitimate = [
    // Dependency ranges and pins: viem ^2.23.2, >=1.0.0, ~0.5.0
    /[\^~]\s*v?$/,
    /[><]=?\s*v?$/,
    // A manifest-style pin: "some-package": "0.5.0"
    /["']\s*v?$/,
    // A required runtime or third-party release, not ours. Allow dots in the
    // subject ("Node.js") and a short clause before the number.
    /\b(node|node\.js|npm|pnpm|typescript|tsup|vitest|viem|python|eas|erc|eip|semver|commonmark)\b[^;.]{0,32}$/i,
  ];

  for (const doc of CHECKED_DOCS) {
    if (!existsSync(join(ROOT, doc))) continue;

    const lines = stripFencedCode(read(doc)).split('\n');
    lines.forEach((line, index) => {
      // Judge each match against the text preceding it. Testing the whole line
      // let one legitimate mention vouch for every other number on it, so
      // "Requires Node 22.11.0; this release is 9.9.9." passed clean.
      for (const match of line.matchAll(versionLiteral)) {
        const preceding = line.slice(0, match.index);
        if (legitimate.some((pattern) => pattern.test(preceding))) continue;

        fail(
          `${doc}:${index + 1} states a version number ("${match[0]}") in prose. ` +
            `Versions live in package.json; point readers at \`giwa --version\` instead.`,
        );
        return;
      }
    });
  }
}

// ── Check 6: every publishable package ships the same LICENSE as the root ─────
//
// npm does not look outside a package directory, so each publishable package needs
// its own copy of the licence text. Copies drift: change the year or the holder in
// one place and the tarball's legal notice stops matching the repository's. That
// mismatch is invisible until someone reads the published package.
//
// Byte comparison rather than a similarity check — a licence that is almost the same
// is a different licence.
function checkLicenseConsistency() {
  const rootPath = join(ROOT, 'LICENSE');
  if (!existsSync(rootPath)) {
    fail('LICENSE is missing from the repository root.');
    return;
  }
  const root = readFileSync(rootPath, 'utf8');

  for (const { dir, manifest } of workspaceManifests()) {
    // Private packages are not published, so they need no copy.
    if (manifest.private === true) continue;

    const relPath = `packages/${dir}/LICENSE`;
    const licensePath = join(ROOT, relPath);
    if (!existsSync(licensePath)) {
      fail(
        `${relPath} is missing. npm does not look outside the package directory, so ` +
          `the published tarball would carry no licence text.`,
      );
      continue;
    }

    if (readFileSync(licensePath, 'utf8') !== root) {
      fail(
        `${relPath} differs from the root LICENSE. The published legal notice must ` +
          `match the repository's — update both, or neither.`,
      );
    }
  }
}

const checks = [
  checkCoreRuntimeDependencies,
  checkRelativeLinks,
  checkAnchors,
  checkPackagesTable,
  checkVersionConsistency,
  checkLicenseConsistency,
];

for (const check of checks) {
  check();
}

if (failures.length > 0) {
  console.error(`\n✖ Documentation checks failed (${failures.length}):\n`);
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  console.error('');
  process.exit(1);
}

console.log(`✓ Documentation checks passed (${checks.length} checks).`);
