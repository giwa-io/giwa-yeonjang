# Security Policy

GIWA Yeonjang handles private keys and signs and sends transactions, so we take security
reports seriously. Thank you for helping keep its users safe.

## Supported versions

Security fixes are released for the latest minor version of each package.

| Package | Version | Supported |
|---------|---------|-----------|
| `@giwa-io/core` | 0.1.x | ✅ |
| `@giwa-io/cli` | 0.1.x | ✅ |

## Reporting a vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests,
or discussions.**

Report it privately through GitHub:

1. Go to the [**Security** tab](https://github.com/giwa-io/giwa-yeonjang/security) of this repository.
2. Click **Report a vulnerability**.
3. Fill in the advisory form.

This keeps the report visible only to you and the maintainers until a fix is released.

Please include as much of the following as you can:

- The package and version affected
- The type of issue (for example: private key exposure, a transaction sent twice, funds
  sent to the wrong recipient, a secret leaked into logs or error messages)
- Steps to reproduce, or a proof of concept
- The impact as you understand it, and how an attacker could exploit it

**Do not include real private keys, seed phrases, or API keys in your report.** Use test
accounts on GIWA Sepolia.

## What to expect

- We will acknowledge your report and keep you informed as we investigate.
- We will work with you on a fix and a disclosure timeline, and publish a
  [GitHub Security Advisory](https://github.com/giwa-io/giwa-yeonjang/security/advisories) when the fix is released.
- We will credit you in the advisory unless you prefer to remain anonymous.

## Scope

In scope: the code in this repository — `@giwa-io/core`, `@giwa-io/cli`, and the published
npm packages.

Out of scope here (please report to the respective project):

- GIWA Chain protocol and node software — [giwa-io/node](https://github.com/giwa-io/node)
- Dojang contracts — [giwa-io/dojang](https://github.com/giwa-io/dojang)
- Third-party dependencies such as [viem](https://github.com/wevm/viem) — report upstream,
  and let us know if GIWA Yeonjang is affected

## Using GIWA Yeonjang safely

- Prefer `--key @file` or the `GIWA_PRIVATE_KEY` environment variable over passing a key on
  the command line, where it can end up in your shell history.
- Do not log `error.cause` from the SDK in production: it holds the underlying viem error,
  whose message includes the RPC URL — and an RPC URL can contain an API key.
- Treat a `TX_NOT_CONFIRMED` result as "sent, outcome unknown" and never resend
  automatically; see [references/error-codes.md](references/error-codes.md).
