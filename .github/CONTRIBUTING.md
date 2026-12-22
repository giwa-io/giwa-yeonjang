# Contributing to GIWA Yeonjang

Thank you for your interest in **GIWA Yeonjang**, the SDK (`@giwa-io/core`) and CLI
(`@giwa-io/cli`) for building on GIWA Chain. This guide explains how to report issues,
set up a development environment, and get a change merged.

By participating, you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to contribute

- **Report a bug** — something behaves differently from the docs, or an error is unclear.
- **Suggest a feature** — a command, an SDK action, or a better default.
- **Improve the docs** — the READMEs, [`references/`](../references), and the agent guide
  ([`SKILL.md`](../SKILL.md)).
- **Contribute code** — fix a bug or implement an agreed feature.

**Security issues are not reported here.** Please follow [SECURITY.md](../SECURITY.md)
instead of opening a public issue.

## Before you start

- **Search first.** Check [existing issues](https://github.com/giwa-io/giwa-yeonjang/issues) and pull requests — the topic may
  already be under discussion.
- **Open an issue before a large change.** For new features, API changes, or anything that
  touches how transactions are sent or confirmed, describe the problem and your proposed
  approach first. A short discussion up front saves you from reworking a finished PR.
- Small fixes (typos, docs, an obvious bug with a test) can go straight to a PR.

## Development setup

**Requirements:** the Node.js version pinned in `.node-version` (the minimum is listed under
`engines` in `package.json`) and [pnpm](https://pnpm.io/) 10 (`corepack enable` picks up the
version in `package.json`).

```bash
git clone https://github.com/giwa-io/giwa-yeonjang.git
cd giwa-yeonjang
pnpm install
pnpm build
```

### Repository layout

| Path | What it is |
|------|------------|
| `packages/core` | `@giwa-io/core` — framework-agnostic SDK built on [viem](https://viem.sh) |
| `packages/cli` | `@giwa-io/cli` — the `giwa` command-line tool, built on the SDK |
| `references/` | Full CLI command reference and error-code reference |
| `SKILL.md`, `AGENTS.md` | Guide for AI agents that drive the CLI |
| `example/` | A runnable passkey smart-account example |
| `test-support/` | The test-wide network guard (see below) |

### Checks

Run these before opening a PR — CI runs the same:

```bash
pnpm lint            # Type checks (tsc --noEmit) for every package
pnpm test            # Unit tests
pnpm test:coverage   # Tests with coverage thresholds (95% lines, branches, functions, statements)
pnpm check:docs      # Docs consistency: links and anchors, versions, licenses, core's runtime deps
```

**Tests never touch the network.** A guard installed by `vitest.setup.ts` blocks every
request that is not to `localhost` and fails the test that made it — even if the error was
caught. Use the mock transport in `packages/core/test/helpers/mock-transport.ts` for viem
clients, or a local HTTP server for transport-level behaviour.

## Coding guidelines

- **TypeScript, strict.** Keep public types precise; avoid `any` in public APIs.
- **The SDK depends only on viem.** Do not add framework or runtime dependencies to
  `@giwa-io/core`. Prefer well-established packages over hand-written code where a
  dependency is justified.
- **Errors are `GIWAError` with a domain-prefixed code** (`TRANSFER_`, `TX_`, `DIAG_`,
  `DOJANG_`, …). A new code must be added to
  [`references/error-codes.md`](../references/error-codes.md).
- **Never report an unknown outcome as a failure.** Once a transaction may have been
  submitted, an unconfirmed result is `TX_NOT_CONFIRMED` — a caller that retries on failure
  could otherwise send funds twice. Changes to submission or confirmation logic need tests
  for lost answers, timeouts, and replacements.
- **Keep secrets out of messages.** viem errors embed the request URL (which may carry an
  RPC API key); surface `shortMessage`, keep the original in `cause`.
- **Update the docs with the code.** A user-visible change updates the relevant README, the
  CLI reference, and — for CLI behaviour — `SKILL.md`. `pnpm check:docs` catches the
  mechanical parts.
- **Add tests.** Every bug fix comes with a test that fails without the fix.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```
feat(cli): add --preconf to balance
fix(core): keep TX_NOT_CONFIRMED when the receipt lookup is rate limited
docs: clarify Dojang attester names
```

You don't need to sign your commits.

## Pull requests

1. Fork the repository and create a branch from `main` (`git checkout -b fix/short-description`).
2. Make your change, with tests and docs.
3. Run the [checks](#checks) above.
4. Open a pull request against `main`, link the related issue (`Closes #123`), and fill in the
   template.

What to expect:

- **Keep PRs small and focused** — one concern per PR is much faster to review.
- A maintainer reviews every PR; CI must pass before it is accepted.
- Maintainers may ask for changes, or take over small follow-ups to get it released.

### How an accepted PR gets released

Pull requests are usually not merged into this repository directly. Maintainers apply an
accepted change to the codebase that releases are built from, and it appears here with the
next release:

- Your PR stays open until that release is out.
- You are credited in [CHANGELOG.md](../CHANGELOG.md) and as a co-author of the release commit.
- The PR is then closed with a link to the release. GitHub shows it as *Closed*, not *Merged*.

## Reporting a bug

Use the **Bug report** issue template and include:

- Package and version (`giwa --version`, or the version of `@giwa-io/core` in your lockfile),
  Node.js version, and OS
- The network (GIWA Sepolia) and, if relevant, a **transaction hash**
- The exact command or code, and the full output — `--json` output helps

**Never paste a private key, a seed phrase, or an RPC URL that contains an API key.** Redact
them before posting.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](../LICENSE).
