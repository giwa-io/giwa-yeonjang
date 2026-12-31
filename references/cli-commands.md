# CLI Command Reference

GIWA CLI (`giwa`) is the command-line toolkit for GIWA Chain (Ethereum L2, OP Stack). It provides commands for account management, asset transfers, contract interaction, transaction queries, and failure diagnostics. Run `giwa --version` to check the installed version.

## Global Options

| Flag | Description |
|------|-------------|
| `--json` | Output as structured JSON. **Must be placed BEFORE the subcommand name** (e.g., `giwa --json account create`, NOT `giwa account create --json`). Success: `{ "ok": true, "result": ... }`. Error: `{ "ok": false, "error": { "code": "...", "message": "..." } }`. |
| `--version` | Show CLI version |
| `--help` | Show help for any command |

## Environment Variables

| Variable | CLI Flag | Purpose |
|----------|----------|---------|
| `GIWA_PRIVATE_KEY` | `--key` | Account private key for signing transactions |
| `GIWA_RPC_URL` | `--rpc` | Custom RPC endpoint (default: giwaSepolia public RPC, which is **rate limited and not meant for production** — use a [node provider](https://docs.giwa.io/tools/node-providers) such as Nodit or QuickNode for sustained use) |
| `GIWA_BUNDLER_URL` | `--bundler-url` | Bundler endpoint for ERC-4337 UserOp mode |
| `GIWA_PRECONF` | `--preconf` | Set to `1` to use Flashblocks preconfirmations on every command (see below) |

**Priority:** CLI flag > environment variable. If both are set, the CLI flag takes precedence.

## Flashblocks Preconfirmation

GIWA runs [Flashblocks](https://docs.giwa.io/network-information/flashblocks): the sequencer preconfirms a transaction within ~200ms, before the 1-second block that will contain it is sealed. RPC nodes return a receipt at that point, so a command can report a result whose block does not exist yet.

Commands that return a transaction result include an `inclusion` field:

| `inclusion` | Meaning |
|-------------|---------|
| `pending` | Not preconfirmed or included yet (`tx get` only) |
| `preconfirmed` | The result is a sequencer preconfirmation, not a sealed block's receipt. It can still change — even if a block at that height has sealed since, this result does not describe it. `blockHash` is `null` because the provisional hash changes on every query. Run `tx get` again for the sealed result |
| `sealed` | The result comes from a sealed L2 block — the `unsafe` stage or later. This is **not** `safe` or `finalized` |
| `unknown` | Write commands only: the transaction was sent and a receipt came back, but the follow-up block lookup failed (e.g. rate limit), so it is not known whether the result is sealed — `status` can still change. Check later with `tx get` — do **not** resend |

**Never treat `preconfirmed` as final.** It is weaker than `unsafe`.

A write command does not report a failure from a preconfirmation alone: a reverted receipt is checked against the sealed block first (up to 5 seconds), and the sealed result is what the command reports. If the sealed result cannot be read — or no receipt arrives at all — the command fails with `TX_NOT_CONFIRMED` and the transaction hash: the outcome is unknown, so **do not resend**; look the hash up with `tx get`. The same code also means the submission itself could not be confirmed: no answer came back (a timeout, a dropped connection, a 5xx from a gateway — with or without a JSON-RPC body), the node said it already has the transaction (`already known`), or it answered with something other than the transaction's hash. The node or bundler may have taken it. A transaction the CLI signed still comes with its hash then — computed from the signed bytes it sent: look it up with `tx get`, its receipt says whether it was taken and what it did. A UserOperation (`fund request --factory`) likewise comes with `details.userOpHash`, computed from the operation it sent: look it up on the bundler as described below. **The account's nonce and recent transactions cannot prove it did not** — an accepted transaction can take a while to show up — so do not resend yet: wait until its outcome is visible (the nonce has moved past it and the transaction appears) before deciding. Running the command again picks a **new** nonce, so if the original was accepted both would run. (Only with a low-level API where you hold the original nonce and set it explicitly does resending with the same nonce guarantee that at most one runs — the CLI and the SDK's write functions do not take a nonce.) A submission the node or bundler explicitly rejected (any other JSON-RPC error — an ERC-4337 bundler error `-32500`…`-32599` to the UserOperation, even with a 5xx, except a 5xx to a batched request (`batch: true`), whose answer viem cannot tie to the request — or a 4xx such as a rate limit) is an ordinary failure. A transaction cancelled or replaced by another with the same nonce fails with `TX_REPLACED` — once the replacement is in a sealed block; before that, `TX_NOT_CONFIRMED` with `details.replacementHash`. After a speed-up the result reports the hash of the transaction that ran.

ERC-4337 requests — smart accounts and `fund request --factory` — wait on the bundler instead. When the bundler receipt cannot be read after the UserOperation was submitted, they also fail with `TX_NOT_CONFIRMED`, with `details.userOpHash` (also in the message) instead of `hash`. **Do not request again until you have read the result from the chain.** The bundler only tells you which bundle transaction to look at; the result itself is the EntryPoint's `UserOperationEvent` in that bundle's sealed receipt:

1. Ask the **same bundler** for the operation's receipt. Use it only when its `userOpHash` is yours and it has a `receipt.transactionHash`; otherwise (null, another hash, a missing field) keep asking.
2. Read that bundle transaction from the chain with the event's ABI, so its logs come back decoded:
3. It must say `"inclusion": "sealed"`. Then take the log with `"eventName": "UserOperationEvent"`, `address` equal to your smart account's EntryPoint (v0.9, the default: `0x433709009B8330FDa32311DF1C2AFA402eD8D009`), and `args.userOpHash` equal to yours — its `args.success` is the result **only if it is a JSON boolean** (`tx get` decodes leniently, so a log with missing data can come back without it). Not sealed yet, no such receipt, no such log, or no boolean `success`: still unconfirmed — wait and **start again from step 1**: a preconfirmed bundle can disappear and the operation land in another one, so ask the bundler for the current bundle hash each time instead of re-reading the old one.

```bash
# 1. which bundle transaction
curl -s https://sepolia-bundler.giwa.io -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_getUserOperationReceipt","params":["<userOpHash>"]}'
# 2–3. the result, from the chain
giwa --json tx get <result.receipt.transactionHash> --abi '[{"type":"event","name":"UserOperationEvent","inputs":[{"name":"userOpHash","type":"bytes32","indexed":true},{"name":"sender","type":"address","indexed":true},{"name":"paymaster","type":"address","indexed":true},{"name":"nonce","type":"uint256","indexed":false},{"name":"success","type":"bool","indexed":false},{"name":"actualGasCost","type":"uint256","indexed":false},{"name":"actualGasUsed","type":"uint256","indexed":false}]}]'
```

The bundler's own `success` field is not the answer: it can come from a preconfirmed bundle, or simply be wrong. The SDK reads the event the same way before it reports a failed operation: a command returns its usual failure code only when the sealed `UserOperationEvent` recorded the failure, with `details.userOpHash` next to the bundle `hash` (the bundle transaction can still show success, so look up the operation, not the bundle). A `success: true` from the bundler is passed on as is — the command reports `ok: true` with the bundle's `inclusion`, even when that is `sealed`; the SDK does not re-check reported successes against the event. If that matters, check the event as above. A receipt the bundler returns for a different `userOpHash` is not trusted — that is `TX_NOT_CONFIRMED` too.

A balance, or the remaining budget from `giwa fund budget`, is supporting information at most: other requests or a new period change them too.

`--preconf` (or `GIWA_PRECONF=1`) is available on every command that accepts `--rpc`. It switches to the Flashblocks endpoint (`https://sepolia-rpc-flashblocks.giwa.io`), and reads from the preconfirmed state — so consecutive transactions see each other's nonce.

How a write waits for its result differs by path. **Transactions sent from a private key (EOA):** with `--preconf` the receipt is checked every 200ms for up to 10 seconds, while the regular wait — which also follows same-nonce replacements — runs alongside from the start; the first to find the receipt wins and the other is cancelled. **ERC-4337 requests** (smart accounts, `fund request --factory`) wait on the bundler's UserOperation receipt either way. It is off by default because the Flashblocks endpoint is rate limited. An explicit `--rpc` (or `GIWA_RPC_URL`) still overrides the endpoint — that RPC must then serve Flashblocks itself, or reads will not see preconfirmed state.

`tx diagnose` waits up to 5 seconds in total for a preconfirmed transaction's block to seal before diagnosing it, because the revert replay needs a sealed block. If the transaction turns up preconfirmed at a later height, it keeps waiting within the same 5 seconds.

## File References

The `@file` pattern allows reading sensitive values from files instead of passing them inline. For example:

```bash
giwa transfer eth --to 0x7099...79C8 --amount 0.1 --key @key.txt
```

This reads the private key from `key.txt`. Prefer `@file` over inline keys to avoid shell history exposure.

## BigInt Serialization

All BigInt values (`balance`, `gasUsed`, `blockNumber`, `totalSupply`, etc.) are serialized as **strings** in `--json` output. For example, a balance of 1 ETH appears as `"1000000000000000000"`, not `1000000000000000000`.

---

### `account create`

Create a new account with a random private key.

```
giwa [--json] account create
```

**Flags:** None.

**Example:**

```bash
giwa account create
```

**JSON Example:**

```bash
giwa --json account create
```

```json
{
  "ok": true,
  "result": {
    "address": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    "privateKey": "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
  }
}
```

> The key shown here and in the `account import` example below is Anvil's
> well-known test account, used so the examples are reproducible.
> **Never send real funds to it**, and never reuse a key that has appeared in
> documentation, a terminal history, or a repository.

---

### `account import`

Import an existing account from a private key.

```
giwa [--json] account import [flags]
```

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--key <hex>` | Yes* | Private key (hex string, `@file` path, or set `GIWA_PRIVATE_KEY`) |

*Required via flag or environment variable.

**Example:**

```bash
giwa account import --key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
```

**JSON Example:**

```bash
giwa --json account import --key @key.txt
```

```json
{
  "ok": true,
  "result": {
    "address": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
  }
}
```

---

### `balance`

Check ETH or token balance for an address.

```
giwa [--json] balance <address> [flags]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<address>` | Account address to check |

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--token <value>` | No | Token address or name/symbol (omit for ETH balance) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |

**Example (ETH):**

```bash
giwa balance 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```

**JSON Example (ETH):**

```bash
giwa --json balance 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```

```json
{
  "ok": true,
  "result": {
    "address": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    "balance": "1000000000000000000",
    "formatted": "1.0"
  }
}
```

**JSON Example (Token):**

```bash
giwa --json balance 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --token 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
```

```json
{
  "ok": true,
  "result": {
    "address": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    "token": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    "balance": "1000000",
    "formatted": "1.0",
    "decimals": 6,
    "symbol": "USDC"
  }
}
```

---

### `token info`

Get token metadata by address or name.

```
giwa [--json] token info <token> [flags]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<token>` | Token contract address or name/symbol to search |

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |

**Example:**

```bash
giwa token info 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
```

**JSON Example:**

```bash
giwa --json token info 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
```

```json
{
  "ok": true,
  "result": {
    "address": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    "name": "USD Coin",
    "symbol": "USDC",
    "decimals": 6,
    "totalSupply": "1000000000000",
    "formattedTotalSupply": "1000000.0"
  }
}
```

---

### `transfer eth`

Transfer native ETH to an address.

```
giwa [--json] transfer eth [flags]
```

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--to <addr>` | Yes | Recipient address |
| `--amount <value>` | Yes | Amount in ETH (e.g., `"1.5"`). An amount that cannot be expressed exactly in wei is rejected, not rounded — more than 18 decimal places, not counting trailing zeros |
| `--key <hex>` | Yes* | Private key (hex, `@file` path, or set `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |

*Required via flag or environment variable.

**Example:**

```bash
giwa transfer eth --to 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --amount 1.0 --key @key.txt
```

**JSON Example:**

```bash
giwa --json transfer eth --to 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --amount 0.1 --key @key.txt
```

```json
{
  "ok": true,
  "result": {
    "hash": "0x4e306c3b2ece6a2a0e4a31a04a8863ecb1e39b6ef8cb22a8e9231ce2fcf3c4a7",
    "from": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    "to": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    "status": "success",
    "inclusion": "preconfirmed"
  }
}
```

---

### `transfer erc20`

Transfer ERC-20 tokens to an address.

```
giwa [--json] transfer erc20 [flags]
```

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--token <addr>` | Yes | Token contract address |
| `--to <addr>` | Yes | Recipient address |
| `--amount <value>` | Yes | Amount in human-readable units (e.g., `"1.5"` for 1.5 USDC). An amount that cannot be expressed exactly in the token's smallest unit is rejected, not rounded — more decimal places than the token's `decimals`, not counting trailing zeros (`1.50` is fine for a 1-decimal token) |
| `--raw` | No | Send raw amount — skip decimal conversion (e.g., `1000000` for 1 USDC with 6 decimals) |
| `--key <hex>` | Yes* | Private key (hex, `@file` path, or set `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |

*Required via flag or environment variable.

**Example:**

```bash
giwa transfer erc20 --token 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 --to 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --amount 1.5 --key @key.txt
```

**JSON Example:**

```bash
giwa --json transfer erc20 --token 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 --to 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --amount 1.5 --key @key.txt
```

```json
{
  "ok": true,
  "result": {
    "hash": "0x7b2ab5e44f3c9a1b8d7e6f5a4c3b2a1d0e9f8c7b6a5d4e3f2a1b0c9d8e7f6a5",
    "from": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    "to": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    "status": "success",
    "inclusion": "preconfirmed"
  }
}
```

---

### `contract read`

Read a contract value (view/pure function call).

```
giwa [--json] contract read <address> <signature> [args...] [flags]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<address>` | Contract address |
| `<signature>` | Solidity function signature (e.g., `"balanceOf(address) view returns (uint256)"`) or function name when used with `--abi` or `--auto-resolve` |
| `[args...]` | Function arguments (integers auto-convert to BigInt, `"true"`/`"false"` to boolean) |

**Important:** Include the return type in the signature for decoded results. Without it, the return value will be `undefined`.

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |
| `--abi <json>` | No | Full ABI JSON string — `<signature>` is used as function name |
| `--auto-resolve` | No | Auto-resolve ABI from Blockscout — `<signature>` is used as function name |

**Example:**

```bash
giwa contract read 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 "balanceOf(address) view returns (uint256)" 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```

**JSON Example:**

```bash
giwa --json contract read 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 "balanceOf(address) view returns (uint256)" 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```

```json
{
  "ok": true,
  "result": "1000000"
}
```

---

### `contract write`

Write to a contract (state-changing call).

```
giwa [--json] contract write <address> <signature> [args...] [flags]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<address>` | Contract address |
| `<signature>` | Solidity function signature (e.g., `"transfer(address,uint256)"`) or function name when used with `--abi` or `--auto-resolve` |
| `[args...]` | Function arguments (integers auto-convert to BigInt, `"true"`/`"false"` to boolean) |

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--key <hex>` | Yes* | Private key (hex, `@file` path, or set `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |
| `--abi <json>` | No | Full ABI JSON string — `<signature>` is used as function name |
| `--auto-resolve` | No | Auto-resolve ABI from Blockscout — `<signature>` is used as function name |
| `--value <eth>` | No | ETH value to send for payable functions (in ETH, e.g., `"1.0"`) |
| `--value-wei <wei>` | No | ETH value to send for payable functions (in wei) |

*Required via flag or environment variable. Cannot specify both `--value` and `--value-wei`.

**Example:**

```bash
giwa contract write 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 "transfer(address,uint256)" 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 1000000 --key @key.txt
```

**JSON Example:**

```bash
giwa --json contract write 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 "approve(address,uint256)" 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 1000000 --key @key.txt
```

```json
{
  "ok": true,
  "result": {
    "hash": "0x3d5e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6",
    "status": "success",
    "inclusion": "preconfirmed",
    "blockNumber": "12345",
    "gasUsed": "52841"
  }
}
```

---

### `tx get`

Get transaction details by hash.

```
giwa [--json] tx get <hash> [flags]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<hash>` | Transaction hash |

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--abi <json>` | No | ABI JSON string for calldata/log decoding |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |
| `--pretty` | No | Pretty-print JSON output (use with `--json`) |

When no `--abi` is provided, ABI auto-resolution is enabled by default (fetches ABI from Blockscout).

**Example:**

```bash
giwa tx get 0x4e306c3b2ece6a2a0e4a31a04a8863ecb1e39b6ef8cb22a8e9231ce2fcf3c4a7
```

**JSON Example:**

```bash
giwa --json tx get 0x4e306c3b2ece6a2a0e4a31a04a8863ecb1e39b6ef8cb22a8e9231ce2fcf3c4a7
```

```json
{
  "ok": true,
  "result": {
    "hash": "0x4e306c3b2ece6a2a0e4a31a04a8863ecb1e39b6ef8cb22a8e9231ce2fcf3c4a7",
    "from": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    "to": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    "nonce": 42,
    "valueWei": "0",
    "valueEth": "0",
    "status": "success",
    "inclusion": "sealed",
    "blockNumber": "12345",
    "gasLimit": "100000",
    "gasUsed": "52841",
    "effectiveGasPrice": "1000000007",
    "data": "0xa9059cbb...",
    "decodedCall": {
      "selector": "0xa9059cbb",
      "functionName": "transfer",
      "inputs": [
        { "name": "to", "type": "address" },
        { "name": "amount", "type": "uint256" }
      ],
      "args": ["0x7099...79C8", "1000000"]
    },
    "logs": [
      {
        "address": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        "logIndex": 0,
        "eventName": "Transfer",
        "args": {
          "from": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
          "to": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
          "value": "1000000"
        }
      }
    ]
  }
}
```

---

### `tx diagnose`

Diagnose a failed transaction.

```
giwa [--json] tx diagnose <hash> [flags]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<hash>` | Transaction hash |

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--abi <json>` | No | ABI JSON string for detailed error decoding |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |
| `--pretty` | No | Pretty-print JSON output (use with `--json`) |

**Cost and trace fields:**

- `gasAnalysis.totalCostWei` = L2 execution fee + `l1Fee` + `operatorFee`, counting only the fees that could be read. `operatorFee` is read from the GasPriceOracle at the transaction's block, and is `0` on GIWA today. Deposit transactions (type `0x7e`) pay neither an operator fee nor an L1 data fee, so both are `0` for them. When `effectiveGasPrice` (L2 execution fee), `l1Fee` (missing from the receipt), or `operatorFee` (oracle not readable) is `null`, that fee is left out and `totalCostWei` is a lower bound — do not book it as the amount paid. The human output then says `total cost: at least … (excludes …)`.
- For reverted transactions the revert data is taken from the execution trace when available, and from an `eth_call` replay otherwise.
- `traceUnavailableReason` says why `trace` is `null` for a reverted transaction: `rate-limited` (retry later — the public RPC rate-limits `debug_traceTransaction`), `unsupported` (use an RPC that serves it), `failed`, or `unverified` — the trace came back but was left out, because checking that the transaction is still in its block failed (retry later) or its top-level frame is not this transaction (another sender, recipient or input). That is still a normal diagnosis, not an RPC failure. It is `null` when the trace was fetched or not needed.
- `reasonSource` says where `reason` came from: `trace` (the transaction's own execution) or `replay` (an `eth_call` on the state after its block — a later transaction in the block can have changed it, so the transaction itself may have failed differently). `reason` is `Transaction reverted with no reason` only when the trace shows no revert data; one that could not be read starts with `Revert reason unknown:`.
- An out-of-gas suggestion accounts for the per-transaction gas cap of 16,777,216 (Upgrade 19, Karst): if the limit was already at the cap it advises splitting the work instead of raising the limit.

**Example:**

```bash
giwa tx diagnose 0x9f8e7d6c5b4a3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8
```

**JSON Example:**

```bash
giwa --json tx diagnose 0x9f8e7d6c5b4a3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8
```

```json
{
  "ok": true,
  "result": {
    "hash": "0x9f8e7d6c5b4a3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8",
    "from": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    "to": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    "status": "reverted",
    "diagnosis": {
      "failureType": "revert",
      "reason": "ERC20: transfer amount exceeds balance",
      "reasonSource": "replay",
      "decodedError": {
        "errorName": "Error",
        "args": ["ERC20: transfer amount exceeds balance"]
      },
      "gasAnalysis": {
        "gasLimit": "100000",
        "gasUsed": "32145",
        "gasUsagePercent": 32.15,
        "isOutOfGas": false,
        "effectiveGasPrice": "3500000000",
        "l1Fee": "42000000000000",
        "operatorFee": "0",
        "totalCostWei": "112507500000000",
        "totalCostEth": "0.0001125075"
      },
      "trace": null,
      "traceUnavailableReason": "rate-limited",
      "suggestion": "The transaction reverted with an error message. Check the function arguments and ensure the caller has sufficient token balance or allowance."
    }
  }
}
```

---

### `fund request`

Request funds from a human wallet's registered funding policy. The agent withdraws tokens within the policy's limits.

```
giwa [--json] fund request [flags]
```

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--human-wallet <addr>` | Yes | Human EOA with registered policy |
| `--policy-id <hex>` | Yes | Policy ID (raw hex bytes32) or policy name string (auto-hashed via keccak256) |
| `--amount <amount>` | Yes | Amount in human-readable token units (e.g., `"0.01"` for ETH, parsed with token decimals) |
| `--key <hex>` | Yes* | Agent private key (hex, `@file` path, or set `GIWA_PRIVATE_KEY`) |
| `--recipient <addr>` | No | Recipient address (default: agent address) |
| `--max-notional <e8>` | No | Max notional E8 for slippage protection (default: 0 = unlimited) |
| `--deadline <seconds>` | No | Deadline in seconds from now (default: 300) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |
| `--bundler-url <url>` | No | Bundler URL for 4337 mode (or set `GIWA_BUNDLER_URL`) |
| `--factory <addr>` | No | GIWASmartAccountFactory address (enables ERC-4337 Smart Account mode) |

*Required via flag or environment variable.

**Note:** When `--factory` and `--bundler-url` are both provided, the command uses ERC-4337 Smart Account mode (submits a UserOperation via the bundler instead of a direct transaction).

**Example:**

```bash
giwa fund request --human-wallet 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --policy-id 0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890 --amount 0.01 --key @key.txt
```

**JSON Example:**

```bash
giwa --json fund request --human-wallet 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --policy-id 0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890 --amount 0.01 --key @key.txt
```

```json
{
  "ok": true,
  "result": {
    "hash": "0x4e306c3b2ece6a2a0e4a31a04a8863ecb1e39b6ef8cb22a8e9231ce2fcf3c4a7",
    "policyId": "0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
    "amount": "10000000000000000",
    "status": "success"
  }
}
```

With `--factory` (4337 mode) the result also has `userOpHash`: the UserOperation's own key. `hash` is the bundle transaction, which can carry other operations — look the operation up by `userOpHash` (see "Flashblocks Preconfirmation").

---

### `fund policy`

View details of a registered funding policy.

```
giwa [--json] fund policy [flags]
```

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--human-wallet <addr>` | Yes | Human EOA address |
| `--policy-id <hex>` | Yes | Policy ID (raw hex bytes32) or policy name string (auto-hashed via keccak256) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |

**Example:**

```bash
giwa fund policy --human-wallet 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --policy-id 0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890
```

**JSON Example:**

```bash
giwa --json fund policy --human-wallet 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --policy-id 0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890
```

```json
{
  "ok": true,
  "result": {
    "enabled": true,
    "agentWallet": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    "token": "0x0000000000000000000000000000000000000000",
    "perTxCapE8": "100000000",
    "periodCapE8": "1000000000",
    "period": 86400,
    "validAfter": 0,
    "validUntil": 0,
    "maxOracleAge": 3600,
    "oracleMode": 0,
    "priceFeed": "0x0000000000000000000000000000000000000000",
    "recipientFixedToAgent": false,
    "emergencyStopped": false
  }
}
```

**Note:** BigInt fields (`perTxCapE8`, `periodCapE8`) are serialized as strings in JSON output.

**Scale depends on `oracleMode`** — the `E8` suffix does not always mean 8 decimals:

| `oracleMode` | Cap scale | Unit |
|--------------|-----------|------|
| `0` (`SINGLE_FEED`) | 8 decimals | USD |
| `1` (`TOKEN_UNIT_FALLBACK`) | the token's own `decimals` | token symbol |

The human-readable output resolves this for you (it reads `decimals` from the token
contract when `oracleMode` is `1`). `--json` returns the raw integers, so read
`oracleMode` first to know what to divide by.

---

### `fund budget`

Check remaining budget for a funding policy in the current period.

```
giwa [--json] fund budget [flags]
```

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--human-wallet <addr>` | Yes | Human EOA address |
| `--policy-id <hex>` | Yes | Policy ID (raw hex bytes32) or policy name string (auto-hashed via keccak256) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |

**Example:**

```bash
giwa fund budget --human-wallet 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --policy-id 0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890
```

**JSON Example:**

```bash
giwa --json fund budget --human-wallet 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --policy-id 0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890
```

```json
{
  "ok": true,
  "result": {
    "periodCapE8": "1000000000",
    "usedE8": "100000000",
    "remainingE8": "900000000"
  }
}
```

---

### `dojang attesters`

List the Dojang attesters registered on GIWA Sepolia, with each one's current address and the Dojang types it can issue.

```
giwa [--json] dojang attesters [flags]
```

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |

Only `upbit` and `testnet-faucet` have published names. Every other attester is shown by its bytes32 id; pass that id to `--attester` as-is.

**Which attester to use:** a wallet that got its Dojang from the [GIWA Playground](https://docs.giwa.io/get-started/giwa-playground) is verified under `testnet-faucet`, not `upbit` — `dojang verify` with the wrong attester returns `false`.

**Where the data comes from:** attester IDs and each type's allowlist are read from contract events through the block explorer (the public RPC refuses full-range `eth_getLogs`); each ID's current address is read from the DojangAttesterBook on-chain.

**JSON Example:**

```bash
giwa --json dojang attesters
```

```json
{
  "ok": true,
  "result": [
    {
      "attesterId": "0xd99b42e778498aa3c9c1f6a012359130252780511687a35982e8e52735453034",
      "name": "upbit",
      "address": "0x09B170CA2A006081042992bCE7379B85a02149C6",
      "dojangTypes": ["address", "balance", "balance-root"],
      "registeredAtBlock": "19431287",
      "registeredAt": "2026-03-06T..."
    },
    {
      "attesterId": "0xaa92f8c143657dde575de430aecaea6ca91f2e6072339b16932d426895d8d678",
      "name": "testnet-faucet",
      "address": "0x63CCe2b569A7bC35895ee24306c1512fefc06121",
      "dojangTypes": ["address"],
      "registeredAtBlock": "12444555",
      "registeredAt": "..."
    }
  ]
}
```

`address` is `null` when an ID is no longer registered. `dojangTypes` lists the types the attester can issue now — any of `address`, `balance`, `balance-root`, `verify-code` — and can be empty (`[]`): always for an unregistered ID, and for a registered attester no resolver currently allows.

The explorer indexes a few seconds behind the chain, while each address is read from the chain. Right after an attester is re-registered or its allowlist changes, the result can briefly pair the new address with the old types — list again a few seconds later.

---

### `dojang verify`

Check whether an address is verified by an attester.

```
giwa [--json] dojang verify <address> [flags]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<address>` | Address to check |

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--attester <id>` | Yes | Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex — see [`dojang attesters`](#dojang-attesters) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |

**JSON Example:**

```bash
giwa --json dojang verify 0x568C6C9C24F4d4d8f0d7d0f6d9c9c9c9c9c9c9c9 --attester upbit
```

```json
{
  "ok": true,
  "result": {
    "address": "0x568C6C9C24F4d4d8f0d7d0f6d9c9c9c9c9c9c9c9",
    "attester": "0x...",
    "verified": true
  }
}
```

### `dojang balance`

Get the verified balance for an address at a snapshot.

```
giwa [--json] dojang balance <address> [flags]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<address>` | Address to check |

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--coin <ticker>` | Yes | Coin ticker (e.g. `ETH`) or raw uint256 coinType |
| `--snapshot <timestamp>` | Yes | Unix timestamp (uint64) of the snapshot |
| `--attester <id>` | Yes | Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex — see [`dojang attesters`](#dojang-attesters) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |

**JSON Example:**

```bash
giwa --json dojang balance 0x568C... --coin ETH --snapshot 1700000000 --attester upbit
```

```json
{
  "ok": true,
  "result": {
    "address": "0x568C...",
    "coin": "ETH",
    "unit": "raw",
    "snapshotAt": "1700000000",
    "attester": "0x...",
    "balance": "1000000000000000000"
  }
}
```

### `dojang code`

Check whether a code hash is verified for a domain by an attester.

```
giwa [--json] dojang code [flags]
```

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--hash <bytes32>` | Yes | Code hash (bytes32 hex) |
| `--domain <domain>` | Yes | Domain string (canonicalized by SDK) |
| `--attester <id>` | Yes | Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex — see [`dojang attesters`](#dojang-attesters) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |

**JSON Example:**

```bash
giwa --json dojang code --hash 0xabc... --domain example.com --attester upbit
```

```json
{
  "ok": true,
  "result": {
    "codeHash": "0xabc...",
    "domain": "example.com",
    "attester": "0x...",
    "verified": true
  }
}
```

### `dojang attest address`

Issue an address-verification attestation. Signs and sends a transaction. The
confirmation prompt is auto-skipped in `--json` mode and with `--yes`.

```
giwa [--json] dojang attest address <recipient> [flags]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<recipient>` | Attestation recipient address |

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--attester <id>` | Yes | Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex — see [`dojang attesters`](#dojang-attesters); must be the ID registered to the signing account — checked against DojangAttesterBook before sending (`DOJANG_INVALID_PARAMS`, with `--yes` and `--json` too). The ID itself is not part of the attestation (not in the EAS calldata); also shown in the summary |
| `--key <hex>` | Yes* | Signer private key (hex, `@file`, or `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |
| `--yes` | No | Skip the confirmation prompt |
| `--expiration <seconds>` | No | Expiration time in unix seconds (0 = none) |
| `--no-revocable` | No | Issue a non-revocable attestation |

\* Required unless provided via `GIWA_PRIVATE_KEY`.

**JSON Example:**

```bash
giwa --json dojang attest address 0x568C... --attester upbit --key @key.txt
```

```json
{
  "ok": true,
  "result": {
    "type": "address",
    "recipient": "0x568C...",
    "hash": "0x...",
    "status": "success"
  }
}
```

### `dojang attest code`

Issue a code-verification attestation.

```
giwa [--json] dojang attest code [flags]
```

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--hash <bytes32>` | Yes | Code hash (bytes32 hex) |
| `--domain <domain>` | Yes | Domain string (canonicalized by SDK) |
| `--attester <id>` | Yes | Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex — see [`dojang attesters`](#dojang-attesters); must be the ID registered to the signing account — checked against DojangAttesterBook before sending (`DOJANG_INVALID_PARAMS`, with `--yes` and `--json` too). The ID itself is not part of the attestation (not in the EAS calldata); also shown in the summary |
| `--recipient <addr>` | No | Attestation recipient (defaults to signer address) |
| `--key <hex>` | Yes* | Signer private key (hex, `@file`, or `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |
| `--yes` | No | Skip the confirmation prompt |
| `--expiration <seconds>` | No | Expiration time in unix seconds (0 = none) |
| `--no-revocable` | No | Issue a non-revocable attestation |

\* Required unless provided via `GIWA_PRIVATE_KEY`.

**JSON Example:**

```bash
giwa --json dojang attest code --hash 0xabc... --domain example.com --attester upbit --key @key.txt
```

### `dojang attest balance`

Issue a balance-verification attestation. Requires a Merkle salt and proofs.

```
giwa [--json] dojang attest balance <recipient> [flags]
```

**Arguments:**

| Argument | Description |
|----------|-------------|
| `<recipient>` | Attestation recipient address |

**Flags:**

| Flag | Required | Description |
|------|----------|-------------|
| `--coin <ticker>` | Yes | Coin ticker (e.g. `ETH`) or raw uint256 coinType |
| `--snapshot <timestamp>` | Yes | Unix timestamp (uint64) of the snapshot |
| `--amount <n>` | Yes | Verified amount (raw integer, base units) |
| `--salt <bytes32>` | Yes | Merkle salt (bytes32 hex) |
| `--proofs <list>` | Yes | Comma-separated bytes32 proofs, or `@file.json` (JSON array of hex) |
| `--attester <id>` | Yes | Attester name (`upbit`, `testnet-faucet`) or raw bytes32 hex — see [`dojang attesters`](#dojang-attesters); it must be the ID registered to the signing account, and its balance root must have been attested by that account — both checked before sending (`DOJANG_INVALID_PARAMS`) |
| `--key <hex>` | Yes* | Signer private key (hex, `@file`, or `GIWA_PRIVATE_KEY`) |
| `--rpc <url>` | No | Custom RPC URL (or set `GIWA_RPC_URL`) |
| `--preconf` | No | Use Flashblocks preconfirmations (or set `GIWA_PRECONF=1`). See [Flashblocks Preconfirmation](#flashblocks-preconfirmation) |
| `--yes` | No | Skip the confirmation prompt |
| `--expiration <seconds>` | No | Expiration time in unix seconds (0 = none) |
| `--no-revocable` | No | Issue a non-revocable attestation |

\* Required unless provided via `GIWA_PRIVATE_KEY`.

**JSON Example:**

```bash
giwa --json dojang attest balance 0x568C... --coin ETH --snapshot 1700000000 \
  --amount 1000000000000000000 --salt 0xabc... --proofs @proofs.json \
  --attester upbit --key @key.txt
```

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
