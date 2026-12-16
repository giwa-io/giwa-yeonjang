# GIWA Yeonjang

[![npm @giwa-io/core](https://img.shields.io/npm/v/@giwa-io/core?label=%40giwa-io%2Fcore)](https://www.npmjs.com/package/@giwa-io/core)
[![npm @giwa-io/cli](https://img.shields.io/npm/v/@giwa-io/cli?label=%40giwa-io%2Fcli)](https://www.npmjs.com/package/@giwa-io/cli)
[![CI](https://github.com/giwa-io/giwa-yeonjang/actions/workflows/ci.yaml/badge.svg)](https://github.com/giwa-io/giwa-yeonjang/actions/workflows/ci.yaml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

SDK and CLI toolkit for GIWA Chain (Ethereum L2, OP Stack).

> *Yeonjang* (연장) is the Korean word for "tools" — this is the toolkit for
> building on GIWA.

## Features

- Transfer ETH and ERC-20 tokens
- Query and decode transactions with automatic ABI resolution
- Read from and write to smart contracts
- Diagnose failed transactions with actionable suggestions
- Check balances and token information
- Dojang on-chain attestations (EAS-based): query and issue verified address / balance / code, revoke verified-address attestations, and list registered attesters
- Flashblocks-aware: results report whether their block is sealed (`inclusion`), and `--preconf` opts into ~200ms preconfirmations
- Account Abstraction (ERC-4337 Smart Accounts, Passkey)
- Browser-wallet (EIP-1193) signing for web dApps — reuse the SDK with MetaMask etc.
- Agent-friendly CLI with structured JSON output (`--json`)

## Documentation

Pick the guide that matches what you're doing:

| I want to… | Start here |
|------------|------------|
| **Use the CLI** from a shell | [packages/cli/README.md](packages/cli/README.md), then [references/cli-commands.md](references/cli-commands.md) for the full command reference |
| **Build with the SDK** (`@giwa-io/core`) | [packages/core/README.md](packages/core/README.md) — full API reference |
| **Integrate an AI agent** | [SKILL.md](SKILL.md) (agent guide with safety defaults & scenarios) · [AGENTS.md](AGENTS.md) (Codex-compatible) |
| **Understand the design** | [Architecture](#architecture) below |
| **Look up an error code** | [references/error-codes.md](references/error-codes.md) |

## Prerequisites

- Node.js >= 20
- pnpm (package manager)

## Installation

```bash
# SDK (viem is a peer dependency, ^2.58.10)
pnpm add @giwa-io/core viem

# CLI (global)
pnpm add -g @giwa-io/cli

# CLI (npx, no install)
npx @giwa-io/cli --help
```

## Quick Start

### SDK

```typescript
import { createGIWAClient, createLocalAccount, transferEth } from '@giwa-io/core';

const account = createLocalAccount({ privateKey: '0x...' });
const client = createGIWAClient({ account });

const result = await transferEth(client, {
  to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  amount: '0.1',
});
console.log('TX Hash:', result.hash);
```

### CLI

```bash
# Check balance
giwa balance 0x70997970C51812dc3A010C7d01b50e0d17dc79C8

# Transfer ETH with JSON output
giwa --json transfer eth \
  --to 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 \
  --amount 0.1 \
  --key 0xYourPrivateKey

# Check whether an address is verified by an attester (dojang)
giwa dojang verify 0x568C... --attester upbit
```

### Dojang (on-chain attestations)

Dojang is GIWA's EAS-based verification layer. Query verification status and issue
attestations from the SDK or the CLI; revoke verified-address attestations from the
SDK (`revokeVerifiedAddress`).

```typescript
import { createGIWAClient, createLocalAccount, isVerifiedAddress, attestVerifiedAddress } from '@giwa-io/core';

const client = createGIWAClient({ account: createLocalAccount({ privateKey: '0x...' }) });
const readClient = { publicClient: client.publicClient, chain: client.chain }; // GIWAReadClient

// Read: is this address verified by the given attester?
const verified = await isVerifiedAddress(readClient, {
  address: '0x568C...',
  attesterId: '0x...', // DojangAttesterId (bytes32)
});

// Write: issue a verified-address attestation (wallet signs)
const { hash, receipt } = await attestVerifiedAddress(client, { address: '0x568C...' });
```

See [packages/core/README.md](packages/core/README.md#dojang) for the full SDK API and
[packages/cli/README.md](packages/cli/README.md) for CLI commands.

## Packages

| Package | Description | README |
|---------|-------------|--------|
| `@giwa-io/core` | Framework-agnostic SDK (`viem` + Dojang contract definitions) | [packages/core/README.md](packages/core/README.md) |
| `@giwa-io/cli` | Commander-based CLI for shell/agent interaction | [packages/cli/README.md](packages/cli/README.md) |

## Architecture

`@giwa-io/core` holds all chain logic; its only runtime dependencies are `viem` and
`@giwa-io/dojang-contracts` (versioned Dojang ABIs and addresses). `@giwa-io/cli`
delegates most work to the core SDK, but also owns its own read-only viem client
and CLI-specific parsing/formatting helpers.

```mermaid
graph TD
    AGENT["AI agent / shell user"] --> CLI["@giwa-io/cli<br/>(Commander, --json)"]
    DEV["dApp / service developer"] --> CORE["@giwa-io/core<br/>(SDK)"]
    WEB["web dApp (browser wallet)"] --> CORE
    CLI --> CORE
    CORE --> VIEM["viem"]
    VIEM --> RPC["GIWA Sepolia RPC"]
    RPC --> CHAIN["GIWA Chain<br/>(contracts / Dojang)"]
    CORE --> BLOCKSCOUT["Blockscout HTTP API<br/>(ABI lookup, separate from RPC)"]
```

**One client, three signing modes.** `createGIWAClient({ account, ... })` unifies
signing behind a single client; the account `type` selects the path:

| Account type | Signer | Required params | Transaction path |
|--------------|--------|-----------------|------------------|
| `local` (LocalAccount) | Private key held by the SDK | `account` | WalletClient |
| `json-rpc` (JsonRpcAccount) | Browser wallet (MetaMask, etc.) — key stays outside the SDK | `account` + `transport: custom(window.ethereum)` | WalletClient |
| `smart` (SmartAccount) | `LocalAccount` (ECDSA) or `WebAuthnAccount` (passkey) | `account` + `bundlerUrl` | BundlerClient (ERC-4337 UserOperation) |

All three account types share the same entry point: build the client once with
`createGIWAClient` and call the same action regardless of account type. Internally,
ETH transfers, Dojang attest/revoke, and agent funding take a shared execution path,
while ERC-20 transfers and contract writes additionally run an EOA-only
`simulateContract` pre-flight (for smart accounts the bundler performs its own
validation, so it is skipped). Use `isEOAClient(client)` to narrow to the
WalletClient path (`local` + `json-rpc`).

For deeper details, see the per-package READMEs linked in [Documentation](#documentation).

## Development

```bash
pnpm install        # Install dependencies
pnpm build          # Build all packages
pnpm test           # Run tests
pnpm test:coverage  # Run with coverage
```

See the [contributing guide](https://github.com/giwa-io/giwa-yeonjang/blob/main/.github/CONTRIBUTING.md) for the full set of
checks and the project conventions.

## Contributing

Bug reports, feature ideas, and pull requests are welcome. Please read the
[contributing guide](https://github.com/giwa-io/giwa-yeonjang/blob/main/.github/CONTRIBUTING.md) first — for larger changes, open an
issue to discuss the approach before writing code. This project follows a
[Code of Conduct](https://github.com/giwa-io/giwa-yeonjang/blob/main/.github/CODE_OF_CONDUCT.md).

## Security

Please do not report security vulnerabilities in public issues. See the
[security policy](https://github.com/giwa-io/giwa-yeonjang/blob/main/SECURITY.md) for how to report them privately.

## Support

- **Questions and bugs:** [GitHub issues](https://github.com/giwa-io/giwa-yeonjang/issues)
- **GIWA Chain documentation:** [docs.giwa.io](https://docs.giwa.io)
- **Release notes:** [CHANGELOG](https://github.com/giwa-io/giwa-yeonjang/blob/main/CHANGELOG.md)

## License

[MIT](LICENSE) © GIWA
