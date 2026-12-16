# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). While the
version is `0.x`, a minor release may contain breaking changes.

`@giwa-io/core` and `@giwa-io/cli` are released together with the same version.

## [Unreleased]

## [0.1.0] - 2026-12-16

First public release.

### Added

- **`@giwa-io/core`** — framework-agnostic SDK for GIWA Chain, built on viem (a peer
  dependency, `^2.58.10`)
  - ETH and ERC-20 transfers; contract reads and writes (by ABI, by human-readable
    signature, or with automatic ABI resolution)
  - Transaction lookup and decoding, with Flashblocks-aware `inclusion`
    (`preconfirmed` / `sealed`)
  - Failed-transaction diagnosis: revert reason, out-of-gas detection, gas and fee breakdown
    (L2 execution, L1 data fee, operator fee), call trace, and a suggested fix
  - Dojang attestations: verified address, balance, and code — query, issue, and revoke, and
    list registered attesters
  - Account types: private key, browser wallet (EIP-1193), and ERC-4337 smart accounts
    (ECDSA or passkey)
  - Agent funding policies
  - Structured errors (`GIWAError`) with domain-prefixed codes; an outcome that could not be
    confirmed after sending is reported as `TX_NOT_CONFIRMED`, never as a failure
- **`@giwa-io/cli`** — the `giwa` command-line tool, built on the SDK
  - Commands for accounts, transfers, balances and tokens, transactions (`tx get`,
    `tx diagnose`), contracts, Dojang, and agent funding
  - `--json` output for scripts and AI agents, and `--preconf` for ~200 ms preconfirmations
- Agent guide ([`SKILL.md`](SKILL.md), [`AGENTS.md`](AGENTS.md)) and full CLI and
  error-code references in [`references/`](references)

[Unreleased]: https://github.com/giwa-io/giwa-yeonjang/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/giwa-io/giwa-yeonjang/releases/tag/v0.1.0
