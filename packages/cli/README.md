# @giwa-io/cli

Command-line interface for GIWA Chain (Ethereum L2, OP Stack). Designed for developers and AI agents.

## Installation

```bash
# Global install
pnpm add -g @giwa-io/cli

# Run without installing
npx @giwa-io/cli --help

# Add to project
pnpm add @giwa-io/cli
```

## Quick Start

```bash
# Create a new account
giwa account create

# Check balance
giwa balance 0xYourAddress

# Transfer ETH
giwa transfer eth --to 0xRecipient --amount 0.1 --key 0xYourKey

# Query transaction
giwa tx get 0xTransactionHash
```

## Commands

### account create

Create a new account with a random private key.

```
giwa [--json] account create
```

**Example:**

```bash
giwa account create
giwa --json account create
```

### account import

Import an existing account from a private key.

```
giwa [--json] account import [flags]
```

| Flag | Description |
|------|-------------|
| `--key <hex>` | Private key (hex, or set `GIWA_PRIVATE_KEY`) |

**Example:**

```bash
giwa account import --key 0xac09...f2ff80
GIWA_PRIVATE_KEY=0xac09...f2ff80 giwa account import
```

### balance

Check ETH or token balance for an address.

```
giwa [--json] balance <address> [flags]
```

| Flag | Description |
|------|-------------|
| `--token <value>` | Token address or name/symbol to check token balance |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |

**Examples:**

```bash
# ETH balance
giwa balance 0x70997970C51812dc3A010C7d01b50e0d17dc79C8

# Token balance by address
giwa balance 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --token 0xA0b86991...

# Token balance by name
giwa balance 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --token usdc
```

### token info

Get token metadata (name, symbol, decimals, total supply).

```
giwa [--json] token info <token> [flags]
```

| Flag | Description |
|------|-------------|
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |

**Examples:**

```bash
# By address
giwa token info 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48

# By name (searches Blockscout)
giwa token info usdc
```

### transfer eth

Send native ETH.

```
giwa [--json] transfer eth [flags]
```

| Flag | Description |
|------|-------------|
| `--to <addr>` | Recipient address (required) |
| `--yes` | Skip that confirmation |
| `--amount <value>` | Amount in ETH, e.g. `"1.5"` (required) |
| `--key <hex>` | Private key (hex, `@file` path, or set `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |

**Example:**

```bash
giwa transfer eth --to 0x7099...79C8 --amount 1.0 --key 0xac09...f2ff80
giwa --json transfer eth --to 0x7099...79C8 --amount 0.5 --key @key.txt
```

### transfer erc20

Send ERC-20 tokens.

```
giwa [--json] transfer erc20 [flags]
```

| Flag | Description |
|------|-------------|
| `--token <addr>` | Token contract address (required) |
| `--to <addr>` | Recipient address (required) |
| `--yes` | Skip that confirmation |
| `--amount <value>` | Amount in human-readable units, e.g. `"1.5"` for 1.5 USDC (required) |
| `--raw` | Send raw amount (skip decimal conversion) |
| `--key <hex>` | Private key (hex, `@file` path, or set `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |

**Examples:**

```bash
giwa transfer erc20 --token 0xA0b8...eB48 --to 0x7099...79C8 --amount 1.5 --key 0xac09...
giwa transfer erc20 --token 0xA0b8...eB48 --to 0x7099...79C8 --amount 1000000 --raw --key 0xac09...
```

### contract read

Read a contract value (view/pure function call).

```
giwa [--json] contract read <address> <signature> [args...] [flags]
```

| Flag | Description |
|------|-------------|
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |
| `--abi <json>` | Full ABI JSON (`<signature>` is used as `functionName` when set) |
| `--auto-resolve` | Auto-resolve ABI from Blockscout (`<signature>` is used as `functionName`) |

The `<signature>` argument is a human-readable function signature. Include the return type for decoded results; without it, the return value will be `undefined`.

Integer arguments are auto-converted to BigInt, `"true"`/`"false"` to boolean.

**Examples:**

```bash
giwa contract read 0xToken "balanceOf(address) view returns (uint256)" 0xUser
giwa --json contract read 0xToken "totalSupply() view returns (uint256)"
giwa contract read 0xToken balanceOf --auto-resolve 0xUser
giwa contract read 0xToken balanceOf --abi '[...]' 0xUser
```

### contract write

Write to a contract (state-changing function call).

```
giwa [--json] contract write <address> <signature> [args...] [flags]
```

| Flag | Description |
|------|-------------|
| `--key <hex>` | Private key (hex, `@file` path, or set `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |
| `--abi <json>` | Full ABI JSON (`<signature>` is used as `functionName` when set) |
| `--auto-resolve` | Auto-resolve ABI from Blockscout (`<signature>` is used as `functionName`) |
| `--value <eth>` | ETH value to send, in ETH (for payable functions) |
| `--value-wei <wei>` | ETH value to send, in wei (for payable functions) |

**Examples:**

```bash
giwa contract write 0xToken "transfer(address,uint256)" 0xTo 1000 --key 0xPK
giwa contract write 0xToken "transfer(address,uint256)" 0xTo 1000 --key @key.txt
giwa contract write 0xAddr "deposit()" --value 1.0 --key 0xPK
```

### tx get

Get transaction details by hash. Automatically resolves ABI from Blockscout for calldata and log decoding unless `--abi` is provided.

```
giwa [--json] tx get <hash> [flags]
```

| Flag | Description |
|------|-------------|
| `--abi <json>` | ABI JSON string for calldata/log decoding |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |
| `--pretty` | Pretty-print JSON output (use with `--json`) |

**Examples:**

```bash
giwa tx get 0xabc123...
giwa --json tx get 0xabc123...
giwa --json --pretty tx get 0xabc123...
```

### tx diagnose

Diagnose a failed transaction. Shows failure type, decoded error, gas analysis, execution trace, and actionable suggestion.

```
giwa [--json] tx diagnose <hash> [flags]
```

| Flag | Description |
|------|-------------|
| `--abi <json>` | ABI JSON for detailed error decoding |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |
| `--pretty` | Pretty-print JSON output (use with `--json`) |

**Examples:**

```bash
giwa tx diagnose 0xabc123...
giwa --json tx diagnose 0xabc123...
giwa --json --pretty tx diagnose 0xabc123...
```

### dojang verify

Check whether an address is verified by an attester (reads `DojangScroll.isVerified`).

```
giwa [--json] dojang verify <address> [flags]
```


| Flag | Description |
|------|-------------|
| `--attester <id>` | **Required.** Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |

**Examples:**

```bash
giwa dojang verify 0x568C... --attester upbit
giwa --json dojang verify 0x568C... --attester upbit
giwa dojang verify 0x568C... --attester 0xabc...   # raw bytes32 attester id
```

### dojang balance

Get the verified balance for an address at a snapshot.

```
giwa [--json] dojang balance <address> [flags]
```


| Flag | Description |
|------|-------------|
| `--coin <ticker>` | **Required.** Coin ticker (e.g. `ETH`) or raw uint256 coinType |
| `--snapshot <timestamp>` | **Required.** Unix timestamp (uint64) of the balance snapshot |
| `--attester <id>` | **Required.** Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |

**Examples:**

```bash
giwa dojang balance 0x568C... --coin ETH --snapshot 1700000000 --attester upbit
giwa --json dojang balance 0x568C... --coin ETH --snapshot 1700000000 --attester upbit
giwa dojang balance 0x568C... --coin 12345 --snapshot 1700000000 --attester upbit   # raw coinType
```

### dojang code

Check whether a code hash is verified for a domain by an attester.

```
giwa [--json] dojang code [flags]
```

| Flag | Description |
|------|-------------|
| `--hash <bytes32>` | **Required.** Code hash (bytes32 hex) |
| `--domain <domain>` | **Required.** Domain string (canonicalized by SDK) |
| `--attester <id>` | **Required.** Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |

**Examples:**

```bash
giwa dojang code --hash 0xabc... --domain example.com --attester upbit
giwa --json dojang code --hash 0xabc... --domain example.com --attester upbit
```

### dojang attesters

List registered attesters, their current address, and the Dojang types each can issue.
Only `upbit` and `testnet-faucet` have published names; pass any other attester to
`--attester` as the bytes32 id shown here. A wallet that got its Dojang from the GIWA
Playground is verified under `testnet-faucet`, not `upbit`.

```bash
giwa dojang attesters
giwa --json dojang attesters
```

### dojang attest address

Issue an address-verification attestation (signs and sends a transaction).

```
giwa [--json] dojang attest address <recipient> [flags]
```

| Flag | Description |
|------|-------------|
| `--attester <id>` | **Required.** Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex; must be the ID registered to the signing account — checked against DojangAttesterBook before sending (`DOJANG_INVALID_PARAMS`, with `--yes` and `--json` too). The ID itself is not part of the attestation (not in the EAS calldata); also shown in the summary |
| `--key <hex>` | Signer private key (hex, `@file` path, or set `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |
| `--yes` | Skip the confirmation prompt |
| `--expiration <seconds>` | Expiration time in unix seconds (0 = none) |
| `--no-revocable` | Issue a non-revocable attestation |

**Examples:**

```bash
giwa dojang attest address 0x568C... --attester upbit --key @key.txt
giwa dojang attest address 0x568C... --attester upbit --key @key.txt --yes --expiration 1800000000
giwa --json dojang attest address 0x568C... --attester upbit --key @key.txt
```

### dojang attest code

Issue a code-verification attestation.

```
giwa [--json] dojang attest code [flags]
```

| Flag | Description |
|------|-------------|
| `--hash <bytes32>` | **Required.** Code hash (bytes32 hex) |
| `--domain <domain>` | **Required.** Domain string (canonicalized by SDK) |
| `--attester <id>` | **Required.** Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex; must be the ID registered to the signing account — checked against DojangAttesterBook before sending (`DOJANG_INVALID_PARAMS`, with `--yes` and `--json` too). The ID itself is not part of the attestation (not in the EAS calldata); also shown in the summary |
| `--recipient <addr>` | Attestation recipient (defaults to signer address) |
| `--key <hex>` | Signer private key (hex, `@file` path, or set `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |
| `--yes` | Skip the confirmation prompt |
| `--expiration <seconds>` | Expiration time in unix seconds (0 = none) |
| `--no-revocable` | Issue a non-revocable attestation |

**Examples:**

```bash
giwa dojang attest code --hash 0xabc... --domain example.com --attester upbit --key @key.txt
giwa --json dojang attest code --hash 0xabc... --domain example.com --attester upbit --key @key.txt --yes
```

### dojang attest balance

Issue a balance-verification attestation (requires a Merkle salt + proofs).

```
giwa [--json] dojang attest balance <recipient> [flags]
```

| Flag | Description |
|------|-------------|
| `--coin <ticker>` | **Required.** Coin ticker (e.g. `ETH`) or raw uint256 coinType |
| `--snapshot <timestamp>` | **Required.** Unix timestamp (uint64) of the snapshot |
| `--amount <n>` | **Required.** Verified amount (raw integer, base units) |
| `--salt <bytes32>` | **Required.** Merkle salt (bytes32 hex) |
| `--proofs <list>` | **Required.** Comma-separated bytes32 proofs, or `@file.json` (JSON array of hex strings) |
| `--attester <id>` | **Required.** Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex; it must be the ID registered to the signing account, and its balance root must have been attested by that account — both checked before sending (`DOJANG_INVALID_PARAMS`) |
| `--key <hex>` | Signer private key (hex, `@file` path, or set `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`) — see [Flashblocks](#flashblocks) |
| `--yes` | Skip the confirmation prompt |
| `--expiration <seconds>` | Expiration time in unix seconds (0 = none) |
| `--no-revocable` | Issue a non-revocable attestation |

**Examples:**

```bash
giwa dojang attest balance 0x568C... --coin ETH --snapshot 1700000000 \
  --amount 1000000000000000000 --salt 0xabc... --proofs 0xdef...,0x123... \
  --attester upbit --key @key.txt

giwa dojang attest balance 0x568C... --coin ETH --snapshot 1700000000 \
  --amount 1000000000000000000 --salt 0xabc... --proofs @proofs.json \
  --attester upbit --key @key.txt --yes
```

## JSON Output

Use the `--json` flag for structured JSON output. The flag must be placed **before** the subcommand:

```bash
giwa --json <command> [subcommand] [args] [flags]
```

**Success envelope:**

```json
{ "ok": true, "result": { ... } }
```

**Error envelope:**

```json
{ "ok": false, "error": { "code": "...", "message": "..." } }
```

**Notes:**

- All `BigInt` values are serialized as strings in JSON output.
- Use `--pretty` (on `tx get` and `tx diagnose`) for indented JSON output.

## Environment Variables

| Variable | CLI Flag | Purpose |
|----------|----------|---------|
| `GIWA_PRIVATE_KEY` | `--key` | Account private key for signing |
| `GIWA_RPC_URL` | `--rpc` | Custom RPC endpoint. The default public RPC is rate limited and not meant for production — use a [node provider](https://docs.giwa.io/tools/node-providers) for sustained use |
| `GIWA_PRECONF` | `--preconf` | `1` to use Flashblocks preconfirmations on every command |

Priority: CLI flag > environment variable.

## Flashblocks

GIWA RPC nodes return a receipt as soon as the sequencer preconfirms a transaction
(~200ms), before its block is sealed. Results say so in an `inclusion` field:
`preconfirmed` (block not sealed — the result can still change), `sealed` (the `unsafe`
stage or later, still not `safe`), `pending`, or — write commands only — `unknown` (the
receipt came back but its block could not be checked, so `status` can still change: look
the hash up again with `tx get`, and do not resend). **Never treat `preconfirmed` as final.**

`--preconf` switches to the Flashblocks endpoint: for transactions sent from a private key,
the receipt is checked every 200ms instead of once per sealed block (ERC-4337 requests still
wait on the bundler), and reads come from the preconfirmed state. It is off by default
because that endpoint is rate limited. With `--rpc` or `GIWA_RPC_URL` set, that URL is kept
instead — it must itself serve Flashblocks, or reads will not see preconfirmed state.

## File References

Values starting with `@` are read from file:

```bash
giwa transfer eth --to 0xRecipient --amount 0.1 --key @key.txt
```

This reads the private key from `key.txt`. Prefer file references over inline keys to avoid shell history exposure.

## Error Handling

Errors are output with domain-prefixed codes. `GIWAError` instances include their structured code; other exceptions are wrapped as `CLI_UNKNOWN_ERROR`.

**JSON mode:**

```json
{ "ok": false, "error": { "code": "TRANSFER_INVALID_ADDRESS", "message": "Invalid recipient address" } }
```

**Human mode:**

```
Error [TRANSFER_INVALID_ADDRESS]: Invalid recipient address
```

Non-`GIWAError` exceptions:

```json
{ "ok": false, "error": { "code": "CLI_UNKNOWN_ERROR", "message": "..." } }
```

## Contributing, security, and license

- Contributions are welcome — see the [contributing guide](https://github.com/giwa-io/giwa-yeonjang/blob/main/.github/CONTRIBUTING.md).
- Report security vulnerabilities privately, as described in the [security policy](https://github.com/giwa-io/giwa-yeonjang/blob/main/SECURITY.md).
- Release notes: [CHANGELOG](https://github.com/giwa-io/giwa-yeonjang/blob/main/CHANGELOG.md).
- Licensed under the [MIT License](LICENSE).

## Network health: doctor

Run `giwa doctor` or `giwa --json doctor` before debugging an integration. The
command checks the RPC chain ID, age of the latest sealed block, and bytecode at
all configured Dojang contracts and resolvers. It requires no key and never
submits transactions. Bytecode presence does not verify contract implementation,
permissions or attestation validity.

Optional flags:

- `--rpc <url>` overrides `GIWA_RPC_URL`; otherwise use the selected chain default.
- `--preconf` selects the Flashblocks endpoint; freshness still reads `latest`.
- `--max-block-age <seconds>` accepts 1–86400 (default 60). Check the local clock.
- `--bundler <url>` checks its chain ID and advertised EntryPoints. Omitted means skipped.
- `--entry-point <address>` selects the required EntryPoint (default SDK v0.9).

Each check reports `pass`, `fail` or `skip`. Exit status is 1 if any check fails,
otherwise 0. JSON keeps the report in `result`; an unhealthy report also has
`ok: false` and error code `DOCTOR_UNHEALTHY`. This is a CLI health verdict,
not an SDK exception. RPC URLs and raw request errors are omitted from output.
The check uses an eight-second deadline per request with no retries.

```bash
giwa --json doctor --bundler https://sepolia-bundler.giwa.io
```
