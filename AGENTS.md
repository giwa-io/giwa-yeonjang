# GIWA Chain CLI

CLI toolkit for GIWA Chain (Ethereum L2, OP Stack). Transfer assets, query transactions, diagnose failures, interact with smart contracts, and manage dojang on-chain attestations.

## Tool

- **Name:** `giwa`
- **JSON mode:** `--json` flag (place before subcommand: `giwa --json <command>`)
- **Default network:** giwaSepolia (mainnet not yet available)
- **Output:** `{ "ok": true, "result": ... }` on success, `{ "ok": false, "error": { "code": "...", "message": "..." } }` on error

## Key Commands

```bash
# Create a new account
giwa --json account create

# Send ETH
giwa --json transfer eth --to <addr> --amount <eth> --key <key>

# Check balance
giwa --json balance <addr>

# Query transaction
giwa --json tx get <hash>

# Diagnose failed transaction
giwa --json tx diagnose <hash>

# Read contract (view call)
giwa --json contract read <addr> <signature> [args]

# Write to contract
giwa --json contract write <addr> <signature> [args] --key <key>

# Check dojang address verification (read-only)
giwa --json dojang verify <addr> --attester upbit

# Issue a dojang address attestation
giwa --json dojang attest address <recipient> --attester upbit --key <key>
```

## Environment Variables

| Variable | Purpose |
|----------|---------|
| `GIWA_PRIVATE_KEY` | Private key for signing (alternative to `--key`) |
| `GIWA_RPC_URL` | Custom RPC endpoint (alternative to `--rpc`). The default public RPC is rate limited |
| `GIWA_PRECONF` | `1` to use Flashblocks preconfirmations (alternative to `--preconf`). Preconfirmed results are not final |

## Full Reference

See [SKILL.md](SKILL.md) for complete documentation including safety defaults, all commands, error codes, and usage scenarios.
