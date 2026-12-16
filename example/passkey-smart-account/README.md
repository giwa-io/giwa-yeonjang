# Passkey Smart Account Example

A minimal example demonstrating ERC-4337 Account Abstraction on GIWA Sepolia using WebAuthn passkeys.

> **Local demo only — do not deploy this or use it in production.**
>
> No endpoint authenticates the caller, and `POST /api/send` submits an on-chain
> transaction. The server binds to `127.0.0.1` and rejects cross-origin requests for
> that reason; both are load-bearing, not hardening. It also keeps one account and
> one signing request in module state, so it serves a single user at a time.
>
> Treat it as a working reference for wiring passkeys to `@giwa-io/core`, not as a
> starting point for a service. See [Security notes](#security-notes) for what a real
> service would need to add.

## What it does

1. **Register a passkey** — creates a P-256 WebAuthn credential in the browser and derives a smart account address.
2. **Send a transaction** — builds a UserOperation, signs it with the passkey, and submits it via a bundler.
3. **Persist credentials** — saves the credential in `localStorage` so the passkey can be reused across page reloads.

## Architecture

The example runs a lightweight Node.js HTTP server that acts as a bridge between the browser (which owns the passkey) and the `@giwa-io/core` SDK (which builds and submits UserOperations).

```
Browser                        Server (Node.js)
  |                                |
  |-- POST /api/credential ------->|  Create smart account
  |<-- { address } ----------------|
  |                                |
  |-- POST /api/send ------------->|  Build UserOp, request signature
  |   (blocked until signed)       |
  |                                |
  |-- GET  /api/sign-request ----->|  Poll for pending sign request
  |<-- { publicKey options } ------|
  |                                |
  |-- navigator.credentials.get() -|  Browser signs with passkey
  |                                |
  |-- POST /api/sign-response ---->|  Submit WebAuthn assertion
  |<-- { txHash } (from /api/send)|  UserOp submitted to bundler
```

## Prerequisites

- Node.js 22+
- pnpm 10+
- A deployed `GIWASmartAccountFactory` contract on GIWA Sepolia
- A bundler endpoint compatible with EntryPoint v0.9

## Setup

```bash
# From the repository root
pnpm install

# Build the core package
pnpm --filter @giwa-io/core build

# Configure environment
cp example/passkey-smart-account/.env.example example/passkey-smart-account/.env
```

Edit `.env` with your values:

| Variable | Description |
|---|---|
| `FACTORY_ADDRESS` | Deployed `GIWASmartAccountFactory` address |
| `BUNDLER_URL` | ERC-4337 bundler RPC endpoint |
| `RPC_URL` | GIWA Sepolia JSON-RPC endpoint (optional, defaults to public RPC) |
| `PORT` | Listen port (optional, defaults to `3000`) |
| `OPEN_BROWSER` | Set to `true` to open a browser on startup (optional, off by default) |

## Run

```bash
pnpm --filter @giwa-io/example-passkey-smart-account start
```

The server starts on `http://localhost:3000`. Open that URL yourself, or set
`OPEN_BROWSER=true` to have it opened for you.

## Key files

| File | Description |
|---|---|
| `src/index.ts` | HTTP server — routes for credential registration, transaction sending, and sign bridging |
| `src/bridge.ts` | Bridges `toPasskeyAccount`'s `getFn` callback to the browser's `navigator.credentials.get()` via polling |
| `public/index.html` | Single-page UI for passkey creation and transaction submission |

## Security notes

What this example does, and what a real service would need instead.

| Area | Here | For a real service |
|---|---|---|
| **Caller identity** | None. Any request that reaches the port is served | Sessions or tokens, checked on every endpoint |
| **Network exposure** | Bound to `127.0.0.1` | Bind publicly only behind authentication and TLS |
| **Cross-origin** | `Origin` allow-list + `application/json` required on POST, which forces a preflight this server never approves | Same, plus CSRF tokens on state-changing routes |
| **Account state** | One `smartAccountAddress` / `giwaClient` in module scope — a second visitor shares the first one's account | Per-session state |
| **Signing requests** | One at a time, tagged with a request id. A second request rejects the first; a response whose id does not match is refused | Keyed by session, with expiry |
| **Request bodies** | Capped at 64 KiB | Same, plus rate limiting |
| **Errors** | Detail to the server console; the response body carries a generic message | Same — viem errors embed the RPC/bundler URL, which often contains an API key |
| **Rate limiting** | None | Required, especially on anything that signs |

The request id in the signing bridge is worth being precise about: it ties a response
back to the request awaiting it, and nothing more. It does not prove who sent the
response. That guarantee comes from the passkey itself — an assertion is only valid if
it was produced by the authenticator holding the credential, and the smart account
verifies that on-chain. A forged response fails there.

