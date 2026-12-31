---
name: giwa-cli
description: CLI toolkit for GIWA Chain (Ethereum L2, OP Stack). Transfer ETH and ERC-20 tokens, query and decode transactions, diagnose failed transactions, read/write smart contracts, and check Dojang attestations. Use when the user mentions giwa, GIWA chain, on-chain actions, blockchain transfers, transaction diagnosis, or smart contract interaction on GIWA network. All commands support --json for structured machine-readable output. Default network is giwaSepolia (testnet only -- mainnet not yet available).
---

# GIWA Chain CLI

CLI toolkit for GIWA Chain (Ethereum L2, OP Stack). Manage accounts, transfer assets, query transactions, diagnose failures, and interact with smart contracts.

## Intake Questions

Before performing any GIWA CLI operation, clarify:

1. **Network:** Which network? (default: giwaSepolia -- mainnet is not yet available)
2. **Task type:** What do you want to do? (transfer / query / contract / diagnose / account / fund)
3. **Wallet access:** Do you have a private key? (required for write operations: transfer, contract write)

## Safety Defaults

- **Confirm before write**: Always confirm with the user before executing transfer or contract write commands
- **Amount cap warning**: Warn the user if transferring > 1 ETH or large token amounts
- **Default testnet**: Always use giwaSepolia (mainnet is NOT available yet)
- **Private key handling**: Prefer `--key @file.txt` over inline key to avoid shell history exposure
- **NEVER commit private keys**: Do not include private keys in code, commits, or logs
- **NEVER use production keys in development**: Use separate test accounts for development and testing
- **Simulate before sending**: For high-value or unfamiliar contract interactions, use `giwa contract read` or dry-run logic before `contract write`
- **Confirm before fund request**: Always confirm with the user before executing fund request commands -- agent is withdrawing from a human wallet
- **Preconfirmed is not final**: A result with `"inclusion": "preconfirmed"` can still change. Never report funds as received on it
- **`TX_NOT_CONFIRMED` means sent, not failed**: the transaction went out but its outcome is unknown. **Never resend** — it may still land, and the user would pay twice. Poll `giwa --json tx get <error.details.hash>` until `inclusion` is `sealed`, then report its `status`; for an ERC-4337 request the error carries `details.userOpHash` instead — see Error Handling. With **no hash at all**, the submission could not be confirmed (no answer came back, or the node said it already has it). The account's nonce and recent transactions cannot prove it was not accepted — do not resend until the original's outcome is visible `TX_REPLACED` means a same-nonce transaction cancelled or replaced it; check `replacementHash` before doing anything else

## Transaction Finality

GIWA Chain is an OP Stack L2 with ~1 second block time, and runs [Flashblocks](https://docs.giwa.io/network-information/flashblocks): the sequencer preconfirms a transaction within ~200ms, before its block is sealed. Transaction states, weakest first:

| State | Meaning | Use for |
|-------|---------|---------|
| `preconfirmed` | Preconfirmed by the sequencer; the block is not sealed yet and the result can still change | Progress feedback only |
| `unsafe` | Sequencer-confirmed, not yet posted to L1 | UI display only |
| `safe` | Posted to L1, not yet finalized | Most business logic |
| `finalized` | L1-finalized, irreversible | Settlement, financial operations |

**MUST NOT** treat `preconfirmed` or `unsafe` status as fund confirmation. Financial logic should require at least `safe` confirmation.

GIWA RPC nodes return a receipt as soon as a transaction is preconfirmed, so a write command usually comes back before its block exists. Commands report this in an `inclusion` field: `preconfirmed` (block not sealed), `sealed` (the `unsafe` stage or later — still not `safe`), `pending` (`tx get` only), or `unknown` (write commands only: the receipt came back but its block could not be checked, so `status` can still change — look the hash up again with `tx get`; do **not** resend). Right after sending, `tx get` may briefly return `TX_NOT_FOUND`; retry after a few seconds. `--preconf` (or `GIWA_PRECONF=1`) switches to the Flashblocks endpoint for faster confirmation — see [Flashblocks Preconfirmation](references/cli-commands.md#flashblocks-preconfirmation). If `--rpc` / `GIWA_RPC_URL` is set, that URL is kept: it must itself serve Flashblocks, or reads will not see preconfirmed state.

## Quick Reference

| Command | Description | Auth |
|---------|-------------|------|
| `giwa doctor` | Diagnose RPC, block freshness, Dojang bytecode; optional bundler | No |
| `giwa account create` | Create new account | No |
| `giwa account import` | Import existing account | No |
| `giwa balance <addr>` | Check ETH balance | No |
| `giwa balance <addr> --token <t>` | Check token balance | No |
| `giwa token info <token>` | Get token metadata | No |
| `giwa transfer eth` | Send ETH | Key |
| `giwa transfer erc20` | Send ERC-20 tokens | Key |
| `giwa contract read` | Read contract (view) | No |
| `giwa contract write` | Write to contract | Key |
| `giwa tx get <hash>` | Query transaction | No |
| `giwa tx diagnose <hash>` | Diagnose failed TX | No |
| `giwa fund request` | Request funds from human wallet | Key |
| `giwa fund policy` | View a funding policy | No |
| `giwa fund budget` | Check remaining budget | No |
| `giwa dojang verify <addr>` | Check address verification (dojang) | No |
| `giwa dojang balance <addr>` | Get verified balance at a snapshot | No |
| `giwa dojang code` | Check code+domain verification | No |
| `giwa dojang attesters` | List attesters, their addresses and Dojang types | No |
| `giwa dojang attest address <recipient>` | Issue address attestation | Key |
| `giwa dojang attest code` | Issue code attestation | Key |
| `giwa dojang attest balance <recipient>` | Issue balance attestation | Key |

## JSON Output

All commands support `--json` for structured output. Place `--json` **before** the subcommand:

```bash
giwa --json <command> [args] [flags]
```

- **Success:** `{ "ok": true, "result": { ... } }`
- **Error:** `{ "ok": false, "error": { "code": "...", "message": "..." } }`
- BigInt values (balance, gasUsed, blockNumber, etc.) are serialized as strings

See [references/cli-commands.md](references/cli-commands.md) for per-command JSON response schemas.

## Error Handling

Errors carry a domain-prefixed code: `ACCOUNT_`, `CLIENT_`, `TRANSFER_`, `CONTRACT_`, `TX_`, `BALANCE_`, `TOKEN_`, `AA_`, `FUNDING_`, `DIAG_`, `DOJANG_`. (`ABI_` exists only inside the SDK — ABI resolution falls back instead of failing — so a command never returns it.)

Non-GIWAError exceptions are wrapped as `CLI_UNKNOWN_ERROR`.

After a write command has sent its transaction from a private key (EOA), it reports a failure only from the sealed result (`TRANSFER_FAILED`, `CONTRACT_WRITE_FAILED`, … with `details.hash`). When the outcome is unknown it returns `TX_NOT_CONFIRMED` instead — see the safety rule above: do not retry it. After a speed-up, `hash` in the result is the transaction that ran.

**ERC-4337 requests** (smart accounts, `fund request --factory`) wait on the bundler. If its receipt cannot be read after the UserOperation was submitted, the command also returns `TX_NOT_CONFIRMED`, with `details.userOpHash`. The operation may still execute. Ask the same bundler (`eth_getUserOperationReceipt`) only for its bundle `receipt.transactionHash`, then read the result from the chain: `giwa --json tx get <that hash> --abi '<UserOperationEvent ABI>'` must be `sealed` and contain a `UserOperationEvent` emitted by your EntryPoint with your `userOpHash` — its `args.success` is the result if it is a JSON boolean (anything else, or no such receipt/event: still unconfirmed — ask the bundler again for the current bundle hash and repeat; the operation may have moved to another bundle) (see [Flashblocks Preconfirmation](references/cli-commands.md#flashblocks-preconfirmation) for the exact commands). The bundler's own `success` field is not the answer. **Until you have that event, do not request again.** When the operation itself failed, the command's failure carries `details.userOpHash` next to the bundle `hash` — look up the UserOperation, not the bundle (which can show success). A balance or `giwa fund budget` is supporting information only — other requests and a new period change them too.

See [references/error-codes.md](references/error-codes.md) for the full catalog with causes and resolutions.

## Scenarios

### Scenario 1: Transfer ETH

**Step 1:** Create or import an account:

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

> The key above is Anvil's well-known test account — it appears in these docs so
> the examples are reproducible. **Never send real funds to it**, and never reuse a
> key that has appeared in documentation, a terminal history, or a repository.

**Step 2:** Transfer 0.1 ETH:

```bash
giwa --json transfer eth --to 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC --amount 0.1 --key @key.txt
```

```json
{
  "ok": true,
  "result": {
    "hash": "0x4e306c3b2ece6a2a0e4a31a04a8863ecb1e39b6ef8cb22a8e9231ce2fcf3c4a7",
    "from": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    "to": "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
    "status": "success",
    "inclusion": "preconfirmed"
  }
}
```

**Step 3:** Verify recipient balance:

```bash
giwa --json balance 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
```

```json
{
  "ok": true,
  "result": {
    "address": "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
    "balance": "100000000000000000",
    "formatted": "0.1"
  }
}
```

**Step 4 (before treating the funds as received):** steps 2 and 3 show `preconfirmed` / `unsafe` state — the transfer is not on L1 yet. For anything financial, wait until its block is `safe`:

```bash
giwa --json tx get 0x4e306c3b2ece6a2a0e4a31a04a8863ecb1e39b6ef8cb22a8e9231ce2fcf3c4a7
# → result.status, result.inclusion, result.blockNumber, result.blockHash

curl -s https://sepolia-rpc.giwa.io -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_getBlockByNumber","params":["safe",false]}'
# → result.number (hex)
```

First, the `tx get` result itself must say `"inclusion": "sealed"` **and** `"status": "success"` — a transfer that succeeded as a preconfirmation can still be `reverted` in the sealed block, and then nothing was received. Use the `blockNumber` and `blockHash` from that same result. It is `safe` when the safe block's `number` is ≥ `blockNumber` and the block at `blockNumber` (`eth_getBlockByNumber` with that height in hex) still has the hash `blockHash`. A different hash means the block was replaced — check the transaction again. The safe head trails the chain by a few minutes (about 5 on GIWA Sepolia when this was written), so poll; `finalized` takes longer.

### Scenario 2: Diagnose Failed Transaction

**Step 1:** Get transaction details:

```bash
giwa --json tx get 0x9f8e7d6c5b4a3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8
```

```json
{
  "ok": true,
  "result": {
    "hash": "0x9f8e7d6c5b4a3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8",
    "from": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    "to": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    "status": "reverted"
  }
}
```

**Step 2:** Run diagnosis:

```bash
giwa --json tx diagnose 0x9f8e7d6c5b4a3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8
```

```json
{
  "ok": true,
  "result": {
    "hash": "0x9f8e7d6c5b4a3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8",
    "status": "reverted",
    "diagnosis": {
      "failureType": "revert",
      "reason": "ERC20: transfer amount exceeds balance",
      "suggestion": "The transaction reverted with an error message. Check the function arguments and ensure the caller has sufficient token balance or allowance."
    }
  }
}
```

### Scenario 3: Read Contract

**Step 1:** Read a token balance using a human-readable signature:

```bash
giwa --json contract read 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 "balanceOf(address) view returns (uint256)" 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```

```json
{
  "ok": true,
  "result": "1000000"
}
```

> **Tip:** Include the return type (`returns (uint256)`) in the signature. Without it, the result will be `undefined`.

### Scenario 4: Agent Funding

**Step 1:** Check funding policy:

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

**Step 2:** Check remaining budget:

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

**Step 3:** Request funds (confirm with user first):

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

### Scenario 5: Dojang Attestation

**Step 1:** Check whether an address is verified by an attester (read-only):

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

**Step 2:** Issue a verified-address attestation (requires a key; confirmation prompt is auto-skipped with `--json`):

```bash
giwa --json dojang attest address 0x568C6C9C24F4d4d8f0d7d0f6d9c9c9c9c9c9c9c9 --attester upbit --key @key.txt
```

> **Attester names:** `upbit` and `testnet-faucet` resolve to their published bytes32 ids. A wallet that got its Dojang from the GIWA Playground is verified under `testnet-faucet` — checking it with `upbit` returns `false`. For any other attester, run `giwa --json dojang attesters` and pass the bytes32 id to `--attester`.
>
> **Auth:** `verify` / `balance` / `code` are read-only (no key). `attest *` sign a transaction and need `--key` (or `GIWA_PRIVATE_KEY`).

## Environment Variables

| Variable | CLI Flag | Purpose |
|----------|----------|---------|
| `GIWA_PRIVATE_KEY` | `--key` | Account private key for signing |
| `GIWA_RPC_URL` | `--rpc` | Custom RPC endpoint (see Network below) |
| `GIWA_BUNDLER_URL` | `--bundler-url` | Bundler endpoint for 4337 mode |
| `GIWA_PRECONF` | `--preconf` | `1` to use Flashblocks preconfirmations on every command |

Priority: CLI flag > environment variable. Use `--key @file.txt` to read from file.

## Network

- **Public RPC is rate limited.** `https://sepolia-rpc.giwa.io` (the default) and the Flashblocks endpoint are "not suitable for production" per the GIWA docs. For sustained use, set `GIWA_RPC_URL` to a [node provider](https://docs.giwa.io/tools/node-providers) (Nodit, QuickNode). Bursts of `tx diagnose` can hit the limit on `debug_traceTransaction`; the result then says `traceUnavailableReason: "rate-limited"`.
- **Test ETH:** [GIWA Faucet](https://faucet.giwa.io/) gives up to 0.005 ETH every 24 hours; [Nodit Faucet](https://faucet.lambda256.io/giwa-sepolia) gives 0.01 ETH every 24 hours. Send the user there when the account cannot pay: a write command fails (`TRANSFER_FAILED`, `CONTRACT_WRITE_FAILED`, …) with a message saying the total cost `exceeds the balance of the account`, or `giwa balance` (ETH) is less than the ETH the transaction carries plus the fee: the amount for `transfer eth`, `--value` / `--value-wei` for `contract write`, and nothing for `transfer erc20` (its amount is in token units, not ETH) — there only the fee counts. (`TRANSFER_INSUFFICIENT_BALANCE` is reserved and not returned today.) A shortfall of the *token* being sent is a contract revert instead — the faucet does not help there.
- **ERC-4337:** smart accounts use the bundler at `https://sepolia-bundler.giwa.io` and EntryPoint v0.9 (`0x433709009B8330FDa32311DF1C2AFA402eD8D009`), which the bundler lists in `eth_supportedEntryPoints`. The GIWA docs do not cover the bundler yet, and list EntryPoint v0.6 and v0.7 only.

## References

- [CLI Command Reference](references/cli-commands.md) -- detailed per-command documentation with all flags, examples, and JSON schemas
- [Error Code Catalog](references/error-codes.md) -- full error code reference with cause and resolution for every code

### Network health

Use `giwa --json doctor` for read-only RPC and deployment checks. Add `--bundler`
to check ERC-4337 support. See [CLI reference](references/cli-commands.md#network-health-doctor).
An unhealthy report exits 1 with `DOCTOR_UNHEALTHY` and includes all checks.
