# Error Codes

GIWA SDK uses domain-prefixed error codes (`ACCOUNT_`, `CLIENT_`, `TRANSFER_`, `CONTRACT_`, `TX_`, `ABI_`, `BALANCE_`, `TOKEN_`, `AA_`, `FUNDING_`, `DIAG_`, `DOJANG_`), plus `CLI_UNKNOWN_ERROR` for non-GIWAError exceptions caught by the CLI output layer. Each error code indicates a specific failure condition with an actionable resolution.

## Error Response Format

When using `--json` mode, errors are returned in this envelope:

```json
{
  "ok": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-readable description of what went wrong"
  }
}
```

The `code` field is always one of the error codes listed below. The `message` field provides context-specific details.

---

### Account

Errors related to wallet and account operations.

| Code | Cause | Resolution |
|------|-------|------------|
| `ACCOUNT_INVALID_PRIVATE_KEY` | Private key is not valid hex format | Provide a `0x`-prefixed 64-character hex string |
| `ACCOUNT_MISSING_ACCOUNT` | No account provided to client | Create an account with `giwa account create` or import one with `giwa account import` first |

```json
{
  "ok": false,
  "error": {
    "code": "ACCOUNT_INVALID_PRIVATE_KEY",
    "message": "Invalid private key format"
  }
}
```

---

### Client

Errors related to client creation and connection.

| Code | Cause | Resolution |
|------|-------|------------|
| `CLIENT_CREATION_FAILED` | Failed to create GIWA client | Check RPC URL and network connectivity |
| `CLIENT_MISSING_ACCOUNT` | Client requires an account for signing | Provide an account when creating the client (use `--key` or `GIWA_PRIVATE_KEY`) |
| `CLIENT_INVALID_CHAIN` | Invalid chain configuration | Use giwaSepolia (the only supported network) |

```json
{
  "ok": false,
  "error": {
    "code": "CLIENT_CREATION_FAILED",
    "message": "Failed to create client: could not connect to RPC endpoint"
  }
}
```

---

### Transfer

Errors related to ETH and ERC-20 token transfers.

| Code | Cause | Resolution |
|------|-------|------------|
| `TRANSFER_INVALID_ADDRESS` | Recipient address is not a valid Ethereum address | Provide a valid `0x`-prefixed address (42 characters) |
| `TRANSFER_INVALID_AMOUNT` | Amount is zero, negative, unparseable, or cannot be expressed exactly in the asset's smallest unit (more decimal places than 18 for ETH or the token's `decimals`, not counting trailing zeros) — it is rejected rather than rounded | Provide a positive amount as a string (e.g., `"1.5"`) within the asset's precision, or a BigInt in base units |
| `TRANSFER_INSUFFICIENT_BALANCE` | Reserved — not returned today. An account that cannot pay fails with `TRANSFER_FAILED` (below) | — |
| `TRANSFER_FAILED` | Transaction reverted on chain, or could not be sent. When the account cannot cover amount + gas, the message says the total cost `exceeds the balance of the account` | Check recipient address, transfer amount, and gas settings. If the ETH balance is short, fund the account — testnet ETH: [GIWA Faucet](https://faucet.giwa.io/) (0.005 ETH / 24h) or [Nodit Faucet](https://faucet.lambda256.io/giwa-sepolia) (0.01 ETH / 24h) |

```json
{
  "ok": false,
  "error": {
    "code": "TRANSFER_INVALID_ADDRESS",
    "message": "Invalid recipient address: not a valid Ethereum address"
  }
}
```

---

### Contract

Errors related to smart contract interaction.

| Code | Cause | Resolution |
|------|-------|------------|
| `CONTRACT_CALL_FAILED` | View/pure function call reverted | Verify the function signature, arguments, and contract address |
| `CONTRACT_WRITE_FAILED` | State-changing call reverted | Check arguments, ETH value, gas settings, and caller permissions |
| `CONTRACT_INVALID_SIGNATURE` | Signature string cannot be parsed | Use a valid Solidity function signature (e.g., `"transfer(address,uint256)"`) |
| `CONTRACT_INVALID_ADDRESS` | Contract address is not valid | Provide a valid `0x`-prefixed Ethereum address |

```json
{
  "ok": false,
  "error": {
    "code": "CONTRACT_INVALID_SIGNATURE",
    "message": "Cannot parse function signature: \"invalidSig\""
  }
}
```

---

### Transaction

Errors related to transaction queries and analysis.

| Code | Cause | Resolution |
|------|-------|------------|
| `TX_NOT_FOUND` | No transaction found for the given hash | **If it was just sent, retry in a few seconds** — nodes that forward to the sequencer do not hold the transaction until it is preconfirmed. Otherwise verify the hash on a block explorer |
| `TX_QUERY_FAILED` | RPC query returned an error | Check RPC URL and network connectivity |
| `TX_NOT_CONFIRMED` | A write command **sent** the transaction — or submitted the ERC-4337 UserOperation — but its outcome could not be confirmed: no receipt before the timeout, the receipt lookup failed, it reverted as a preconfirmation and the sealed result could not be read — or the submission itself could not be confirmed (no answer: a timeout, a dropped connection, a 5xx; or the node said `already known`; an ERC-4337 bundler error `-32500`…`-32599` to the UserOperation is a rejection, not this — unless it came as a 5xx to a batched request (`batch: true`), which cannot be tied to the request and stays this), so it may have been accepted. In that last case the CLI (which signs with your key) still gives `details.hash`: the hash of the signed transaction it sent — look it up like any other, its receipt says whether it was taken; a UserOperation's comes with `details.userOpHash`, computed from the operation sent; only a submission whose signed bytes the SDK never saw (a browser wallet's) has **no hash**. The account's nonce and recent transactions cannot prove it was not accepted: wait until its outcome is visible before sending again — a new call picks a new nonce, so both could run `details.hash` is the transaction; for a UserOperation it is `details.userOpHash` (either is also in the message) | **Never resend** — it may still land, and resending can pay twice. Transaction: `giwa tx get <hash>` until `inclusion` is `sealed`, then act on its `status`. UserOperation: ask the same bundler (`eth_getUserOperationReceipt` with `userOpHash`) only for the bundle `receipt.transactionHash`, then read the result from the chain — `giwa tx get <that hash> --abi <UserOperationEvent ABI>` must be `sealed` and contain a `UserOperationEvent` from your EntryPoint with your `userOpHash`; its `success`, if it is a JSON boolean, is the result. No such receipt or event yet, or no boolean `success`: still unconfirmed — start again from the bundler (the operation may have moved to another bundle), do not resubmit (see "Flashblocks Preconfirmation" in the CLI reference) |
| `TX_REPLACED` | The transaction was cancelled or replaced by another with the same nonce, so the original request did not run. `details` has `hash`, `replacementHash`, and `reason` (`cancelled` / `replaced`). A speed-up (`repriced`) is not an error — its receipt is returned | Check `replacementHash` to see what ran instead; resend only if the original request is still wanted |
| `ABI_RESOLVE_FAILED` | ABI auto-resolution failed (internal) | Not thrown to callers; internal fallback mechanism. If ABI resolution fails, the system continues without decoded data |

```json
{
  "ok": false,
  "error": {
    "code": "TX_NOT_FOUND",
    "message": "Transaction not found: 0x1234.... If it was just sent, it may not have reached this node yet — retry in a few seconds."
  }
}
```

---

### Balance

Errors related to balance queries.

| Code | Cause | Resolution |
|------|-------|------------|
| `BALANCE_INVALID_ADDRESS` | Address is not a valid Ethereum address | Provide a valid `0x`-prefixed address |
| `BALANCE_FAILED` | Balance query RPC call failed | Check RPC URL and address validity |

```json
{
  "ok": false,
  "error": {
    "code": "BALANCE_INVALID_ADDRESS",
    "message": "Invalid address: not a valid Ethereum address"
  }
}
```

---

### Token

Errors related to token information and search.

| Code | Cause | Resolution |
|------|-------|------------|
| `TOKEN_INVALID_ADDRESS` | Token address is not valid | Provide a valid `0x`-prefixed contract address |
| `TOKEN_INFO_FAILED` | Token metadata query failed | Verify the address is an ERC-20 contract |
| `TOKEN_SEARCH_FAILED` | Search returned no results or ambiguous matches | Use the exact token contract address instead of name/symbol |

```json
{
  "ok": false,
  "error": {
    "code": "TOKEN_SEARCH_FAILED",
    "message": "Multiple tokens match \"USDC\". Use a token address."
  }
}
```

---

### Account Abstraction

Errors related to ERC-4337 smart account operations.

| Code | Cause | Resolution |
|------|-------|------------|
| `AA_MISSING_CLIENT` | Bundler client not provided | Create a client with `createGIWABundlerClient` |
| `AA_MISSING_OWNERS` | No owners specified for smart account | Provide at least one owner (address or public key) |
| `AA_INVALID_OWNER` | Owner format is invalid | Use a valid Ethereum address or public key bytes |
| `AA_ACCOUNT_CREATION_FAILED` | Smart account deployment failed | Check owner configuration and factory contract |
| `AA_SEND_USER_OP_FAILED` | UserOperation submission to bundler failed — or (`sendTransaction`) the operation was included but its call reverted, with `details.userOpHash` and `details.hash` | Check bundler endpoint and account funding. A submitted operation whose result cannot be read is `TX_NOT_CONFIRMED` instead |
| `AA_BUNDLER_CLIENT_FAILED` | Bundler client creation failed | Verify bundler RPC URL |
| `AA_SIGN_FAILED` | UserOperation signing failed | Check signer key or WebAuthn credential |
| `AA_PASSKEY_CREATION_FAILED` | WebAuthn passkey creation failed | Check browser WebAuthn support |
| `AA_PASSKEY_INVALID_CREDENTIAL` | Passkey credential is invalid | Create a new passkey credential |

```json
{
  "ok": false,
  "error": {
    "code": "AA_SEND_USER_OP_FAILED",
    "message": "Failed to submit UserOperation: bundler returned error"
  }
}
```

---

### Diagnostics

Errors related to transaction failure diagnostics.

A trace that could not be fetched, a reason that could not be read, or an error that did not
decode is **not** an error: `tx diagnose` / `diagnoseTransaction` still returns the diagnosis,
with `trace: null` and `traceUnavailableReason`, a `reason` starting with
`Revert reason unknown:`, or the raw revert data — see `tx diagnose` in the CLI reference. The
call itself fails only with `DIAG_TX_PENDING` (below), `TX_NOT_FOUND`, or `TX_QUERY_FAILED`
(the transaction could not be read).

| Code | Cause | Resolution |
|------|-------|------------|
| `DIAG_TX_PENDING` | Transaction is still pending (no receipt yet), or it is preconfirmed and its block did not seal within 5 seconds, or its block changed while it was being diagnosed (a reorg) | Wait a few seconds, then retry |
| `DIAG_TRACE_FAILED`, `DIAG_DECODE_FAILED` | Reserved: not returned by any command or action today (see above) | — |

```json
{
  "ok": false,
  "error": {
    "code": "DIAG_TX_PENDING",
    "message": "Transaction is still pending and cannot be diagnosed"
  }
}
```

---

### Agent Funding

Errors related to agent funding operations (fund request, policy, budget).

| Code | Cause | Resolution |
|------|-------|------------|
| `FUNDING_POLICY_NOT_FOUND` | No policy registered for the given policyId | Verify policyId and that the human wallet has registered a policy |
| `FUNDING_POLICY_INACTIVE` | Policy is disabled, expired, not yet active, or emergency stopped | Check policy validity period and enabled status |
| `FUNDING_REQUEST_FAILED` | fundAgent transaction reverted or deadline passed, or the request was rejected before it was accepted | Check amount, deadline, and human wallet balance. (A request that may have been accepted — submitted with no answer, or with a result that could not be read — is `TX_NOT_CONFIRMED`, not this: do not request again until that one is resolved) |
| `FUNDING_AGENT_MISMATCH` | Signer address doesn't match policy's registered agent wallet | Use the correct agent key matching the policy's agentWallet |
| `FUNDING_DELEGATION_MISSING` | Human wallet has not delegated via EIP-7702, or delegated to an incompatible contract | Verify human wallet has delegated to a valid GIWAAgentFunding contract |

```json
{
  "ok": false,
  "error": {
    "code": "FUNDING_POLICY_NOT_FOUND",
    "message": "No funding policy found for the given policyId on human wallet 0x7099..."
  }
}
```

---

### Dojang

Errors related to dojang on-chain attestation operations (verify, balance, code, attest, revoke).

| Code | Cause | Resolution |
|------|-------|------------|
| `DOJANG_QUERY_FAILED` | A dojang read reverted or the RPC call failed (includes schema resolution failures, unregistered schemas, and `dojang attesters` explorer failures) | DojangScroll reverts are spelled out in the message: no verified address, no verified balance, no balance root, or **a balance root attested by a different attester than requested** — check `--attester` (`giwa dojang attesters` lists them). Otherwise verify the address/schema and RPC endpoint |
| `DOJANG_NOT_VERIFIED` | Reserved code. Read actions (`isVerifiedAddress` / `isVerifiedCode`) return a boolean (`verified: false`) rather than throwing, so this code is not currently emitted | No action needed; check the boolean result instead of catching this code |
| `DOJANG_ATTEST_FAILED` | An `EAS.attest` transaction reverted or failed | Check attester permissions, params, and wallet balance; inspect the wrapped `shortMessage` |
| `DOJANG_REVOKE_FAILED` | Revocation failed a preflight check (not found / schema mismatch / already revoked / not revocable / caller is not the original attester) or the `EAS.revoke` transaction reverted | Read the message for the specific reason; only the original attester can revoke a revocable, unrevoked attestation |
| `DOJANG_INVALID_COIN_TYPE` | The provided ticker/coinType could not be encoded or decoded | Use a supported ticker (e.g. `ETH`) or a valid raw uint256 coinType |
| `DOJANG_INVALID_PARAMS` | Required attestation parameters are missing or malformed | Check the required params for the action (e.g. `salt`/`proofs` for balance attestations) |
| `DOJANG_ADDRESS_NOT_FOUND` | No dojang contract address (e.g. DojangScroll / SchemaBook) is known for the chain | Pass an explicit address override, or use a chain where dojang contracts are deployed |

```json
{
  "ok": false,
  "error": {
    "code": "DOJANG_REVOKE_FAILED",
    "message": "Only the original attester (0x09B1...) can revoke this attestation; connected wallet is 0x7099..."
  }
}
```

---

## CLI Unknown Error

Non-GIWAError exceptions (unexpected errors, unhandled rejections) are wrapped by the CLI output layer with the code `CLI_UNKNOWN_ERROR`:

```json
{
  "ok": false,
  "error": {
    "code": "CLI_UNKNOWN_ERROR",
    "message": "An unexpected error occurred: <original error message>"
  }
}
```

This code indicates a bug or an unhandled edge case. If encountered repeatedly, report it as an issue.

## CLI network health

`DOCTOR_UNHEALTHY`: `giwa doctor` completed and at least one health check failed.
Inspect `result.checks`; correct the indicated RPC, clock, deployment or bundler configuration.
