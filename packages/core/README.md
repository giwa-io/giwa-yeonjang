# @giwa-io/core

Framework-agnostic SDK for GIWA Chain (Ethereum L2, OP Stack). Built on [viem](https://viem.sh/).

## Installation

```bash
pnpm add @giwa-io/core viem
```

`viem` is a peer dependency (`^2.58.10`): the SDK takes viem's `Transport`, `Client` and
account types, so your app and the SDK must share one viem. With two copies — say your app
pins an older viem — TypeScript rejects your transport or client (`Type 'CustomTransport' is
not assignable to type 'Transport'`). To upgrade, raise your app's viem to the range above
(`pnpm add viem@^2.58.10`) and check that only one copy is installed (`pnpm why viem`).

## Quick Start

```typescript
import { createGIWAClient, createLocalAccount, transferEth } from '@giwa-io/core';

// Create an account from a private key
const account = createLocalAccount({ privateKey: '0x...' });

// Create a client (defaults to GIWA Sepolia testnet)
const client = createGIWAClient({ account });

// Transfer ETH
const result = await transferEth(client, {
  to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  amount: '0.1', // string amounts parsed via parseEther
});
console.log('TX Hash:', result.hash);
console.log('Status:', result.receipt.status);
```

## API Reference

### Client

#### `createGIWAClient(params): GIWAClient`

Create a client for signing and sending transactions.

```typescript
import { createGIWAClient, createLocalAccount } from '@giwa-io/core';

const account = createLocalAccount({ privateKey: '0x...' });
const client = createGIWAClient({
  account,
  // chain?: Chain (default: giwaSepolia)
  // rpcUrl?: string (override default RPC)
});
```

**Browser wallet (dApp / web frontend)**

In a browser, the user's wallet (MetaMask etc.) holds the key — never pass a
private key to the SDK. Connect via EIP-1193, then create the client with a
`json-rpc` account and a `custom()` transport. Every read/write action below
works unchanged; the wallet prompts the user to sign.

```typescript
import { custom, parseEventLogs } from 'viem';
import { createGIWAClient, attestVerifiedAddress, getAttestation } from '@giwa-io/core';

// 1. Connect — the wallet, not this SDK, holds the key
const [address] = await window.ethereum.request({ method: 'eth_requestAccounts' });

// 2. Create the client (browser-wallet signing)
const client = createGIWAClient({
  account: { address, type: 'json-rpc' },
  transport: custom(window.ethereum),
});

// 3. Write — the wallet prompts the user to sign
const recipient = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const { hash, receipt } = await attestVerifiedAddress(client, { address: recipient });

// 4. The attestation UID comes from the EAS `Attested` event in the receipt.
//    (getVerifiedAddressAttestationUid() resolves via DojangScroll instead, but
//     that path only returns a UID for attesters registered in DojangAttesterBook.)
const [attestedLog] = parseEventLogs({
  abi: [{
    type: 'event',
    name: 'Attested',
    inputs: [
      { name: 'recipient', type: 'address', indexed: true },
      { name: 'attester', type: 'address', indexed: true },
      { name: 'uid', type: 'bytes32', indexed: false },
      { name: 'schemaUID', type: 'bytes32', indexed: true },
    ],
  }],
  logs: receipt.logs,
});
const uid = attestedLog.args.uid;

// 5. Read it back from chain
const attestation = await getAttestation(client, { uid });
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `account` | `LocalAccount \| JsonRpcAccount \| SmartAccount` | Account for signing |
| `chain` | `Chain` | Chain to connect to (default: `giwaSepolia`) |
| `rpcUrl` | `string` | Custom RPC URL |
| `transport` | `Transport` | Custom transport (default: `http(rpcUrl)`). Pass `custom(window.ethereum)` with a `{ address, type: 'json-rpc' }` account to sign via a browser wallet (EIP-1193) — the wallet holds the key, not the SDK. For such an account it must be the wallet's own transport, not a `fallback(...)` (`CLIENT_MISSING_TRANSPORT`): a fallback would pass a transaction the wallet already took on to another transport. For fallback reads, build your own `publicClient` (e.g. `createPublicClient({ chain, transport: fallback([...]) })`) and pass `{ publicClient, chain }` to the actions typed with `GIWAReadClient` — e.g. `getBalance`, `readContract`. A private-key account may use a `fallback(...)`: its reads fall back, but its signed transactions go to the fallback's first transport only (followed into a nested fallback) — a fallback would hand a submission whose answer was lost to the next RPC, whose answer (`nonce too low`) would then hide whether the first one took it. |

**Returns:** `GIWAClient` with `publicClient`, `walletClient` (EOA / browser wallet) or `bundlerClient` (Smart Account), `account`, `chain`, `address`.

#### `GIWAReadClient`

Read-only client type for queries that do not require a wallet.

```typescript
const readClient: GIWAReadClient = { publicClient, chain };
```

#### `isEOAClient(client): boolean`

Type guard: returns `true` for a client backed by a `WalletClient` — both EOA (`LocalAccount`) and browser-wallet (`JsonRpcAccount`) clients — and `false` only for a Smart Account (which uses a `BundlerClient`).

---

### Transfer

#### `transferEth(client, params): Promise<TransferResult>`

Send native ETH.

```typescript
import { transferEth } from '@giwa-io/core';

const result = await transferEth(client, {
  to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  amount: '1.5', // string: parsed via parseEther
  // amount: 1500000000000000000n  // or bigint: raw wei
});

console.log(result.hash);    // Transaction hash
console.log(result.from);    // Sender address
console.log(result.to);      // Recipient address
console.log(result.receipt);  // Full transaction receipt
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `to` | `Address` | Recipient address |
| `amount` | `bigint \| string` | Amount in wei (bigint) or ETH (string, parsed via `parseEther`) |

#### `transferErc20(client, params): Promise<TransferResult>`

Send ERC-20 tokens.

```typescript
import { transferErc20 } from '@giwa-io/core';

const result = await transferErc20(client, {
  token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  amount: '10.5', // string: decimals fetched on-chain automatically
  // amount: 10500000n  // or bigint: raw token units
});
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `token` | `Address` | ERC-20 token contract address |
| `to` | `Address` | Recipient address |
| `amount` | `bigint \| string` | Raw token units (bigint) or human-readable value (string, decimals resolved on-chain) |

**Returns:** `TransferResult` with `{ hash, from, to, receipt }`, and `userOpHash` for a
smart-account call — the UserOperation's own key (`hash` is the bundle transaction, which
can carry other operations). The other write actions (`writeContract`, `attest*`,
`revoke*`, `fundAgent`) return `userOpHash` the same way.

---

### Balance

#### `getBalance(client, params): Promise<BalanceResult>`

Get native ETH balance.

```typescript
import { getBalance } from '@giwa-io/core';

const result = await getBalance(client, {
  address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
});

console.log(result.balance);    // bigint (wei)
console.log(result.formatted);  // string (e.g. "1.5")
```

**Returns:** `{ address, balance (bigint), formatted (string) }`

#### `getTokenBalance(client, params): Promise<TokenBalanceResult>`

Get ERC-20 token balance.

```typescript
import { getTokenBalance } from '@giwa-io/core';

const result = await getTokenBalance(client, {
  token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
});

console.log(result.formatted);  // "100.5"
console.log(result.symbol);     // "USDC"
console.log(result.decimals);   // 6
```

**Returns:** `{ address, token, balance, formatted, decimals, symbol }`

---

### Token

#### `getTokenInfo(client, params): Promise<TokenInfo>`

Get token metadata (name, symbol, decimals, total supply).

```typescript
import { getTokenInfo } from '@giwa-io/core';

const info = await getTokenInfo(client, {
  token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
});

console.log(info.name);                  // "USD Coin"
console.log(info.symbol);                // "USDC"
console.log(info.decimals);              // 6
console.log(info.formattedTotalSupply);  // "1000000.0"
```

**Returns:** `{ address, name, symbol, decimals, totalSupply, formattedTotalSupply }`

#### `searchTokens(client, params): Promise<TokenSearchResult[]>`

Search tokens by name or symbol via Blockscout.

```typescript
import { searchTokens } from '@giwa-io/core';

const results = await searchTokens(client, { query: 'USDC' });
results.forEach((t) => console.log(t.symbol, t.address));
```

**Returns:** Array of `{ address, name, symbol, decimals, totalSupply, formattedTotalSupply, holders, transferCount?, iconUrl? }`

---

### Transaction

#### `getTransaction(client, params): Promise<TransactionInfo>`

Query a transaction by hash with optional calldata and log decoding.

```typescript
import { getTransaction } from '@giwa-io/core';

// Auto-resolve ABI from Blockscout
const info = await getTransaction(client, {
  hash: '0xabc123...',
  autoResolve: true,
});

console.log(info.status);        // 'success' | 'reverted' | 'pending'
console.log(info.inclusion);     // 'pending' | 'preconfirmed' | 'sealed' — see Flashblocks below
console.log(info.from);          // Sender
console.log(info.to);            // Recipient (null for contract creation)
console.log(info.valueEth);      // ETH value as string
console.log(info.decodedCall);   // { functionName, args, inputs, selector } or null
console.log(info.logs);          // DecodedLog[] | RawLog[] | null (pending)
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `hash` | `Hash` | Transaction hash |
| `abi` | `Abi` | ABI for calldata/log decoding |
| `autoResolve` | `boolean` | Auto-fetch ABI from Blockscout (default: `false`) |

**Key types:**

- `TransactionStatus`: `'success' | 'reverted' | 'pending'`
- `TransactionInclusion`: `'pending' | 'preconfirmed' | 'sealed'` — `preconfirmed` has a block number but `blockHash: null`, because its block is not sealed yet
- `DecodedCall`: `{ functionName, args, inputs, selector }`
- `DecodedLog`: `{ eventName, args, address, logIndex }`
- `RawLog`: `{ address, topics, data, logIndex }`

---

### Contract

#### `readContract(client, params): Promise<unknown>`

Call a view/pure contract function. Supports three input paths:

**Path 1: Human-readable signature** (simplest)

```typescript
import { readContract } from '@giwa-io/core';

// IMPORTANT: include return type in signature or result is undefined
const balance = await readContract(client, {
  address: '0xTokenAddress',
  signature: 'balanceOf(address) view returns (uint256)',
  args: ['0xHolderAddress'],
});
console.log(balance); // 1000000n
```

**Path 2: ABI + functionName**

```typescript
const balance = await readContract(client, {
  address: '0xTokenAddress',
  abi: erc20Abi,
  functionName: 'balanceOf',
  args: ['0xHolderAddress'],
});
```

**Path 3: autoResolve** (fetches ABI from Blockscout)

```typescript
const balance = await readContract(client, {
  address: '0xTokenAddress',
  autoResolve: true,
  functionName: 'balanceOf',
  args: ['0xHolderAddress'],
});
```

#### `writeContract(client, params): Promise<ContractWriteResult>`

Call a state-changing contract function. Same three input paths as `readContract`.

```typescript
import { writeContract } from '@giwa-io/core';

const result = await writeContract(client, {
  address: '0xTokenAddress',
  signature: 'transfer(address,uint256)',
  args: ['0xRecipient', 1000000n],
});

console.log(result.hash);     // Transaction hash
console.log(result.receipt);   // Transaction receipt
```

For payable functions, pass `value` in wei:

```typescript
const result = await writeContract(client, {
  address: '0xContractAddress',
  signature: 'deposit()',
  value: 1000000000000000000n, // 1 ETH in wei
});
```

**Returns:** `ContractWriteResult` with `{ hash, receipt }`

---

### Diagnostics

#### `diagnoseTransaction(client, params): Promise<DiagnosedTransaction>`

Diagnose why a transaction failed. Returns the full transaction info plus a `diagnosis` object with failure classification, decoded error, gas analysis, execution trace, and an actionable suggestion.

```typescript
import { diagnoseTransaction } from '@giwa-io/core';

const result = await diagnoseTransaction(client, {
  hash: '0xFailedTxHash...',
  // abi?: Abi  // optional, for custom error decoding
});

console.log(result.status);                   // 'reverted'
console.log(result.diagnosis.failureType);     // 'revert' | 'out-of-gas' | 'nonce-error' | ...
console.log(result.diagnosis.reason);          // Human-readable reason
console.log(result.diagnosis.decodedError);    // { errorName, args } or null
console.log(result.diagnosis.gasAnalysis);     // Gas usage details + L1 fee + operator fee
console.log(result.diagnosis.trace);           // Call tree or null
console.log(result.diagnosis.traceUnavailableReason); // why trace is null, if it is
console.log(result.diagnosis.suggestion);      // Actionable suggestion (always non-empty)
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `hash` | `Hash` | Transaction hash to diagnose |
| `abi` | `Abi` | Optional ABI for custom error decoding |

**`DiagnosisResult` fields:**

| Field | Type | Description |
|-------|------|-------------|
| `failureType` | `FailureType \| null` | `'revert'`, `'out-of-gas'`, `'nonce-error'`, `'insufficient-funds'`, `'unknown'`, or `null` (success) |
| `reason` | `string \| null` | Human-readable failure reason. `'Transaction reverted with no reason'` only when the trace shows the transaction returned no data; a reason that could not be read starts with `'Revert reason unknown:'` |
| `reasonSource` | `'trace' \| 'replay' \| null` | Where `reason` came from: the trace (the transaction's own execution) or an `eth_call` replay on the state *after* its block — which a later transaction in the block can have changed, so the transaction itself may have failed differently. `null` when there is none |
| `decodedError` | `DecodedError \| null` | `{ errorName, args }` from revert data |
| `gasAnalysis` | `GasAnalysis` | `{ gasLimit, gasUsed, gasUsagePercent, isOutOfGas, effectiveGasPrice, l1Fee, operatorFee, totalCostWei, totalCostEth }` — see below |
| `trace` | `TraceCall[] \| null` | Flattened call tree. `null` for successful transactions (not traced) and when the trace could not be fetched |
| `traceUnavailableReason` | `'rate-limited' \| 'unsupported' \| 'failed' \| 'unverified' \| null` | Why `trace` is `null` for a reverted transaction: the RPC rate-limited `debug_traceTransaction` (retry later), does not serve it (use another RPC), failed otherwise, or the trace came back but was left out (`unverified`): checking that the transaction is still in its block failed (retry later), or its top-level frame is not this transaction's. `null` when the trace was fetched or not needed |
| `suggestion` | `string` | Actionable next step (always non-empty) |

**`GasAnalysis` cost fields:**

| Field | Type | Description |
|-------|------|-------------|
| `l1Fee` | `bigint \| null` | OP Stack L1 data fee from the receipt. `0` for deposit transactions (type `0x7e`), which pay none; otherwise `null` if the receipt has none |
| `operatorFee` | `bigint \| null` | OP Stack operator fee, read from the GasPriceOracle (`getOperatorFee`) at the transaction's block. `0` for deposit transactions (type `0x7e`), which pay none, and `0` on GIWA today; `null` if it cannot be read |
| `totalCostWei` | `bigint` | L2 execution fee + `l1Fee` + `operatorFee`, each counted when known — a lower bound when one of them is `null` |

For reverted transactions the revert data comes from the execution trace when available, and from an `eth_call` replay otherwise. An out-of-gas suggestion accounts for the per-transaction gas cap of 16,777,216 (Upgrade 19, Karst); deposit transactions are exempt.

---

### Dojang

Dojang is GIWA's on-chain verification layer built on EAS (Ethereum Attestation
Service). Read verification status via `DojangScroll`, list attestations via the
`AttestationIndexer`, and issue/revoke attestations via `EAS`.

Read actions accept a `GIWAReadClient` (`{ publicClient, chain }`); write actions
need a wallet-backed `GIWAClient`.

**Attester IDs.** `DOJANG_ATTESTER_IDS` has the two IDs whose names are published:
`UPBIT_KOREA` and `TESTNET_FAUCET`. A wallet that received its Dojang from the
[GIWA Playground](https://docs.giwa.io/get-started/giwa-playground) is verified under
`TESTNET_FAUCET` — querying with `UPBIT_KOREA` returns `false`. `KNOWN_ATTESTERS` is a
snapshot of their addresses; IDs can be re-registered to a new address, so read the
current one from `listDojangAttesters` when it matters.

#### `listDojangAttesters(client): Promise<DojangAttesterInfo[]>`

List the registered attesters with their current address and the Dojang types each
can issue (`'address' | 'balance' | 'balance-root' | 'verify-code'`).

```typescript
import { listDojangAttesters } from '@giwa-io/core';

for (const a of await listDojangAttesters(readClient)) {
  console.log(a.name ?? a.attesterId, a.address, a.dojangTypes);
}
```

Attester IDs and per-type allowlists come from contract events read through the block
explorer (the public RPC refuses full-range `eth_getLogs`); each ID's current address is
read on-chain. `name` is `null` for IDs whose name is not published; `address` is `null`
when an ID is no longer registered, and `dojangTypes` can be empty.

The two sources are not pinned to one block, and the explorer indexes a few seconds
behind the chain. Right after an attester is re-registered or an allowlist changes, a
result can pair the new address with the old types — so do not treat `dojangTypes` as
the current permission in that window; list again a few seconds later. A malformed or
truncated explorer history fails with `DOJANG_QUERY_FAILED` instead of returning a
partial list.

#### `isVerifiedAddress(client, params): Promise<boolean>`

Check whether an address is verified by a given attester.

```typescript
import { isVerifiedAddress } from '@giwa-io/core';

const verified = await isVerifiedAddress(readClient, {
  address: '0x568C...',
  attesterId: '0xabc...', // DojangAttesterId (bytes32)
});
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `address` | `Address` | Address to check |
| `attesterId` | `Hex` | DojangAttesterId (bytes32) |
| `dojangScrollAddress` | `Address` | Optional DojangScroll address override |

#### `getVerifiedAddressAttestationUid(client, params): Promise<Hex>`

Get the EAS attestation UID that backs an address's verification by a given attester
(reads `DojangScroll`). Returns `zeroHash` when there is no such attestation.

```typescript
import { getVerifiedAddressAttestationUid } from '@giwa-io/core';

const uid = await getVerifiedAddressAttestationUid(readClient, {
  address: '0x568C...',
  attesterId: '0xabc...',
});
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `address` | `Address` | Address to look up |
| `attesterId` | `Hex` | DojangAttesterId (bytes32) |
| `dojangScrollAddress` | `Address` | Optional DojangScroll address override |

#### `getVerifiedBalance(client, params): Promise<bigint>`

Get the verified balance for an address at a snapshot time.

```typescript
import { getVerifiedBalance } from '@giwa-io/core';

const amount = await getVerifiedBalance(readClient, {
  address: '0x568C...',
  coinType: 'ETH',          // ticker (auto-encoded) or raw bigint coinType
  snapshotAt: 1700000000n,  // uint64 unix timestamp
  attesterId: '0xabc...',
});
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `address` | `Address` | Address to check |
| `coinType` | `bigint \| string` | Raw coinType (bigint) or ticker (string, encoded via `toCoinType`) |
| `snapshotAt` | `bigint` | uint64 unix timestamp of the snapshot |
| `attesterId` | `Hex` | DojangAttesterId (bytes32) |
| `dojangScrollAddress` | `Address` | Optional DojangScroll address override |

#### `isVerifiedCode(client, params): Promise<boolean>`

Check whether a code hash is verified for a domain by an attester.

```typescript
import { isVerifiedCode, computeCodeHash } from '@giwa-io/core';

const verified = await isVerifiedCode(readClient, {
  codeHash: computeCodeHash('source code...'), // or a bytes32 hash directly
  domain: 'example.com',                        // canonicalized internally
  attesterId: '0xabc...',
});
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `codeHash` | `Hex` | bytes32 code hash (see `computeCodeHash`) |
| `domain` | `string` | Domain string (canonicalized internally) |
| `attesterId` | `Hex` | DojangAttesterId (bytes32) |
| `dojangScrollAddress` | `Address` | Optional DojangScroll address override |

#### `listAttestations(client, params): Promise<Hex[]>`

List historical attestation UIDs from one `AttestationIndexer` key bucket for a
schema + attester. An omitted `key` selects only the zero-key bucket, not all
keys. Balance and BalanceRoot records use the coin/snapshot key below.
Returned UIDs are historical; fetch and validate the records before treating
any as currently verified.

```typescript
import { listAttestations } from '@giwa-io/core';

const uids = await listAttestations(readClient, {
  schemaUid: '0x...',   // EAS schema UID (bytes32)
  attester: '0x568C...',
  // key: '0x...',      // exact bucket, default zero for keyless schemas
});
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `schemaUid` | `Hex` | EAS schema UID (bytes32) |
| `attester` | `Address` | Attester address |
| `key` | `Hex` | Exact bytes32 bucket; omitted selects only keyless attestations |
| `attestationIndexerAddress` | `Address` | Optional AttestationIndexer address override |

#### `getBalanceAttestationKey(coinType, snapshotAt): Hex`

Compute the exact index key used by the Balance and BalanceRoot resolvers.
`coinType` accepts a ticker or raw uint256 bigint; `snapshotAt` is a uint64 bigint.
Invalid ranges raise `DOJANG_INVALID_PARAMS`; invalid tickers raise
`DOJANG_INVALID_COIN_TYPE`.

```typescript
import { getBalanceAttestationKey, listAttestations } from '@giwa-io/core';

const uids = await listAttestations(readClient, {
  schemaUid: balanceSchemaUid, // the EAS schema UID, not the Dojang schema ID
  attester: attesterAddress,
  key: getBalanceAttestationKey('ETH', 1700000000n),
});
```

The key is `keccak256(abi.encode(uint256 coinType, uint64 snapshotAt))`.
A listing across all snapshots requires discovering keys from indexed events;
the contract provides no wildcard key.

#### `getAttestation(client, params): Promise<Attestation>`

Read the full on-chain EAS attestation record by UID. A non-existent UID returns a
zeroed record — treat `attestation.uid === zeroHash` as "not found".

```typescript
import { getAttestation } from '@giwa-io/core';

const attestation = await getAttestation(readClient, { uid: '0x...' });
// attestation.revocationTime > 0n  → revoked
// attestation.expirationTime > 0n && < now  → expired
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `uid` | `Hex` | bytes32 EAS attestation UID |
| `easAddress` | `Address` | Optional EAS address override |

**Returns:** `Attestation` — `{ uid, schema, time, expirationTime, revocationTime, refUID, recipient, attester, revocable, data }`.

#### `attestVerifiedAddress(client, params): Promise<AttestResult>`

Issue a verified-address attestation. The connected wallet signs and sends the
`EAS.attest` transaction.

```typescript
import { attestVerifiedAddress } from '@giwa-io/core';

const { hash, receipt } = await attestVerifiedAddress(client, {
  address: '0x568C...',        // recipient
  // expirationTime: 0n,       // 0n = no expiration
  // revocable: true,          // default true
});
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `address` | `Address` | Attestation recipient |
| `attesterId` | `Hex` | Optional DojangAttesterId. When set, the signing account must be the address registered to it in DojangAttesterBook — checked before sending (`DOJANG_INVALID_PARAMS`). Only checked: the ID is not part of the attestation |
| `expirationTime` | `bigint` | Optional expiration (0n = none) |
| `revocable` | `boolean` | Optional, default `true` |
| `easAddress` / `schemaBookAddress` / `dojangAttesterBookAddress` | `Address` | Optional address overrides |

#### `attestVerifiedCode(client, params): Promise<AttestResult>`

Issue a code-verification attestation (`codeHash` + `domain`).

```typescript
import { attestVerifiedCode, computeCodeHash } from '@giwa-io/core';

const { hash } = await attestVerifiedCode(client, {
  codeHash: computeCodeHash('source code...'),
  domain: 'example.com',
  // address: '0x568C...',     // recipient, defaults to client.address
});
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `codeHash` | `Hex` | bytes32 code hash (see `computeCodeHash`) |
| `domain` | `string` | Domain string (canonicalized internally) |
| `address` | `Address` | Optional recipient (defaults to `client.address`) |
| `attesterId` | `Hex` | Optional DojangAttesterId. When set, the signing account must be the address registered to it in DojangAttesterBook — checked before sending (`DOJANG_INVALID_PARAMS`). Only checked: the ID is not part of the attestation |
| `expirationTime` | `bigint` | Optional expiration (0n = none) |
| `revocable` | `boolean` | Optional, default `true` |
| `easAddress` / `schemaBookAddress` / `dojangAttesterBookAddress` | `Address` | Optional address overrides |

#### `attestVerifiedBalance(client, params): Promise<AttestResult>`

Issue a balance-verification attestation. Requires a Merkle `salt` + `proofs` and
an `attesterId` (used to resolve the BalanceRoot refUID).

```typescript
import { attestVerifiedBalance } from '@giwa-io/core';

const { hash } = await attestVerifiedBalance(client, {
  address: '0x568C...',
  coinType: 'ETH',
  snapshotAt: 1700000000n,
  amount: 1000000000000000000n,
  salt: '0x...',            // bytes32
  proofs: ['0x...', '0x...'], // bytes32[] Merkle proofs
  attesterId: '0xabc...',
});
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `address` | `Address` | Attestation recipient |
| `coinType` | `bigint \| string` | Raw coinType (bigint) or ticker (string) |
| `snapshotAt` | `bigint` | uint64 unix timestamp of the snapshot |
| `amount` | `bigint` | Verified amount (base units) |
| `salt` | `Hex` | bytes32 Merkle salt |
| `proofs` | `Hex[]` | bytes32[] Merkle proofs |
| `attesterId` | `Hex` | DojangAttesterId (resolves the BalanceRoot refUID). The signing account must be its current address in the DojangAttesterBook that DojangScroll reads (its `_dojangAttesterBook()`; a `dojangAttesterBookAddress` override must be that Book, and a failed lookup stops with `DOJANG_QUERY_FAILED`) and the root's attester — both checked before sending (`DOJANG_INVALID_PARAMS`; a root EAS does not find is `DOJANG_QUERY_FAILED`) |
| `expirationTime` | `bigint` | Optional expiration (0n = none) |
| `revocable` | `boolean` | Optional, default `true` |
| `easAddress` / `schemaBookAddress` / `dojangScrollAddress` / `dojangAttesterBookAddress` | `Address` | Optional address overrides |

#### `revokeVerifiedAddress(client, params): Promise<AttestResult>`

Revoke a verified-address attestation via `EAS.revoke`. Preflight-checks the target
(exists, schema matches, revocable, not already revoked, caller is the original
attester) before sending, failing early with a specific reason instead of an opaque
on-chain revert.

```typescript
import { revokeVerifiedAddress } from '@giwa-io/core';

const { hash, receipt } = await revokeVerifiedAddress(client, { uid: '0x...' });
```

**Params:**

| Param | Type | Description |
|-------|------|-------------|
| `uid` | `Hex` | bytes32 EAS attestation UID to revoke |
| `easAddress` / `schemaBookAddress` | `Address` | Optional address overrides |

#### Dojang Utilities

```typescript
import { toCoinType, toTicker, computeCodeHash, canonicalizeDomain } from '@giwa-io/core';

toCoinType('ETH');                  // bigint — encode a ticker to a coinType
toTicker(toCoinType('ETH'));        // 'ETH' — decode a coinType back to its ticker
computeCodeHash('source...');       // Hex — bytes32 code hash for isVerifiedCode / attestVerifiedCode
canonicalizeDomain('Example.COM');  // string — canonical domain form
```

---

### ABI Utilities

#### `resolveABI(address, options?): Promise<Abi | null>`

Resolve a contract's ABI through a multi-source chain:

1. Blockscout verified source (including proxy traversal)
2. Well-known ABI registry (ERC-20, ERC-721, ERC-1155 by function selector)
3. 4byte.directory fallback (partial ABI from selector)

Returns `null` on failure (graceful degradation).

```typescript
import { resolveABI } from '@giwa-io/core';

const abi = await resolveABI('0xContractAddress', {
  chain: giwaSepolia, // optional, defaults to giwaSepolia
});

if (abi) {
  console.log('Resolved ABI with', abi.length, 'entries');
}
```

#### `parseSignature(signature): Abi`

Convert a human-readable function signature to a viem `Abi` array.

```typescript
import { parseSignature } from '@giwa-io/core';

const abi = parseSignature('transfer(address,uint256)');
// Returns: [{ type: 'function', name: 'transfer', inputs: [...], outputs: [] }]

// With return type
const abi2 = parseSignature('balanceOf(address) view returns (uint256)');
```

---

### Account

#### `createLocalAccount(params): LocalAccount`

Create an account from a hex-encoded private key.

```typescript
import { createLocalAccount } from '@giwa-io/core';

const account = createLocalAccount({ privateKey: '0xac0974...' });
console.log(account.address); // '0xf39Fd6e51...'
```

---

### Account Abstraction

Advanced ERC-4337 Smart Account support for gasless transactions and passkey-based signing.

#### `toGIWASmartAccount(params): Promise<SmartAccount>`

Create an ERC-4337 Smart Account.

```typescript
import { toGIWASmartAccount, createLocalAccount } from '@giwa-io/core';
import { createPublicClient, http } from 'viem';
import { giwaSepolia } from 'viem/chains';

const viemClient = createPublicClient({ chain: giwaSepolia, transport: http() });
const signer = createLocalAccount({ privateKey: '0x...' });

const smartAccount = await toGIWASmartAccount({
  client: viemClient,
  owners: [{ type: 'address', address: signer.address }],
  factoryAddress: '0xFactoryAddress',
  signer,
});
```

#### `createGIWABundlerClient(params): BundlerClient`

Create a bundler client for submitting UserOperations.

```typescript
import { createGIWABundlerClient } from '@giwa-io/core';

const bundlerClient = createGIWABundlerClient({
  account: smartAccount,
  bundlerUrl: 'https://bundler.example.com',
});
```

#### `sendTransaction(client, params): Promise<Hash>`

Send a transaction via the bundler (UserOperation under the hood).

```typescript
import { sendTransaction } from '@giwa-io/core';

const hash = await sendTransaction(bundlerClient, {
  to: '0xRecipient',
  value: 0n,
  data: '0x',
});
```

It resolves when the bundler reports that the operation's call succeeded. That report can
come from a preconfirmed bundle, which is not final yet, and only the bundle hash is
returned. Before relying on the result, check that the bundle is sealed —
`getTransaction(client, { hash })` gives its `inclusion` — and that the EntryPoint's
`UserOperationEvent` in it for your account (`sender`, with the operation's `nonce`) has
`success: true`. A submitted operation whose result cannot be read throws
`TX_NOT_CONFIRMED` (`details.userOpHash`) — see
[After a transaction is sent](#after-a-transaction-is-sent).

#### Passkey Support

```typescript
import { createPasskeyCredential, toPasskeyAccount } from '@giwa-io/core';

// Create a WebAuthn credential (browser environment)
const credential = await createPasskeyCredential({ name: 'My GIWA Account' });

// Convert to a passkey-based account for signing
const passkeyAccount = toPasskeyAccount({ credential });
```

---

## Error Handling

All SDK errors are instances of `GIWAError` with domain-prefixed codes.

```typescript
import { GIWAError, GIWAErrorCode } from '@giwa-io/core';

try {
  await transferEth(client, { to: 'invalid', amount: '1.0' });
} catch (error) {
  if (error instanceof GIWAError) {
    console.log(error.code);    // 'TRANSFER_INVALID_ADDRESS'
    console.log(error.message); // Human-readable message
  }
}
```

**Error code prefixes:**

| Prefix | Domain |
|--------|--------|
| `ACCOUNT_` | Wallet / account |
| `CLIENT_` | Client creation / connection |
| `TRANSFER_` | Asset transfer |
| `CONTRACT_` | Contract interaction |
| `TX_` | Transaction query / analysis |
| `BALANCE_` | Balance queries |
| `TOKEN_` | Token info / search |
| `AA_` | Account Abstraction (ERC-4337) |
| `DIAG_` | Diagnostics |
| `FUNDING_` | Agent funding (`fundAgent`) |
| `DOJANG_` | Dojang (attestation) |

### After a transaction is sent

For transactions sent from a private key (EOA), the write actions (`transferEth`,
`transferErc20`, `writeContract`, `attest*`, …) report a failure after sending only from the
sealed result, and after a speed-up `hash` is the transaction that ran. Two codes mean
something else:

- **`TX_NOT_CONFIRMED`** — the transaction was sent, but its outcome is unknown (no receipt
  before the timeout, the lookup failed, or it reverted as a preconfirmation and the sealed
  result could not be read). **Do not resend**: it may still land. Look up
  `error.details.hash` with `getTransaction` until `inclusion` is `'sealed'`. For a
  smart-account call the operation was submitted to the bundler and the error carries
  `details.userOpHash`. The bundler's receipt (`bundlerClient.getUserOperationReceipt`) only
  names the bundle transaction; read the result from the chain the way the SDK does: fetch
  that transaction's receipt with `publicClient.getTransactionReceipt`, require it to be
  sealed (`getReceiptInclusion` → `'sealed'`), and take `success` from the
  `UserOperationEvent` in its logs that your smart account's EntryPoint emitted for this
  `userOpHash` (a boolean `success` only). No receipt or no such event yet: still
  unconfirmed — ask the bundler again for the *current* bundle hash and repeat from there (a
  preconfirmed bundle can vanish and the operation land in another), and do not send again.
  When the submission itself could not be confirmed — no answer came back, the node said it
  already has it, or it answered with something other than the transaction's hash — a
  transaction signed by this SDK (a private-key account) still has `details.hash`: the hash
  of the signed bytes it sent. Look it up like any other: its receipt says whether it was
  taken and what it did. A UserOperation submission likewise has `details.userOpHash` —
  computed from the operation it sent, the chain and the account's EntryPoint version — so
  look it up on the bundler (`eth_getUserOperationReceipt`) as described above. With
  neither (a browser wallet signed it, so the SDK never saw the signed bytes, or a
  UserOperation the SDK could not hash — a client without its chain or EntryPoint version):
  wait until its outcome is visible (the account's nonce has moved past it and the
  transaction or operation appears) before sending again;
  a new call picks a new nonce, so both could run. With a browser wallet (a `json-rpc`
  account) this can also come from the wallet's own checks before sending (its chain-id
  check), which the SDK cannot tell apart from a lost submission. If you approved the
  transaction in the wallet, treat it as sent: follow it by its hash in the wallet's
  activity and do not send again until its outcome is visible. Send again only if the
  wallet itself says this request ended before it was sent (rejected, or failed before
  sending). No approval prompt yet, or nothing in the wallet's activity, is not proof: the
  request can still be waiting in the wallet, and EIP-1193 says nothing about how complete
  or how current that list is. A `TX_NOT_CONFIRMED` with `details.replacementHash` means a
  same-nonce transaction replaced it as a preconfirmation whose sealed block could not be
  confirmed yet — check both hashes again.
- **`TX_REPLACED`** — a transaction with the same nonce cancelled or replaced it, so the
  original request did not run (`details.replacementHash`, `details.reason`). Reported only
  once the replacement is in a sealed block. A speed-up is not an error: its receipt is
  returned. Replacements are found by the transaction's sender and nonce, which the SDK
  knows only for transactions it signed: for a browser wallet's transaction, a speed-up or
  cancel made in the wallet is not detected if the RPC never returns the original by its
  hash (a forwarding node before preconfirmation) — the wait ends `TX_NOT_CONFIRMED` with
  the original hash; the wallet's activity shows the replacement.

Smart-account (ERC-4337) calls — the write actions with a smart-account client, and
`sendTransaction(bundlerClient, …)` — wait on the bundler. Once the UserOperation is
submitted, a failed wait or an incomplete bundler answer is `TX_NOT_CONFIRMED` with
`details.userOpHash`; do not send it again until the operation's receipt says what happened.
A balance or `getRemainingBudget` is not proof — other requests and a new period change them.
The operation's own `success` decides the outcome. A `false` from the bundler is checked
against the sealed bundle's EntryPoint event first, and the action fails with its usual code
only when that event records the failure; a `true` from the bundler is taken as is (the
receipt's inclusion says whether the bundle is sealed). When the call reverted — even if the
bundle transaction succeeded — the action fails with its usual code — `details` then
has `userOpHash` next to the bundle `hash` (a lookup of the bundle hash alone shows success).
`sendTransaction` fails with `AA_SEND_USER_OP_FAILED`. A bundler answer for a different
`userOpHash` is treated as unreadable: `TX_NOT_CONFIRMED`.

### Logging errors safely

`GIWAError.message` and `toJSON()` are safe to surface: when an error originates in
viem, only its `shortMessage` is used, so the RPC request URL and body are left out.

`error.cause` is different. It holds the original viem error, whose `message`
embeds the request URL — and an RPC endpoint often carries an API key in its path.
That means:

```typescript
try {
  await getBalance(client, { address });
} catch (error) {
  console.error(error);          // ⚠️ prints `cause`, URL and key included
  console.error(error.message);  // ✓ safe
}
```

An uncaught throw has the same effect: Node prints the whole chain, `cause` included.
Log `error.message` and `error.code` in anything that ships logs off the machine, and
keep `cause` for local debugging.

## Chain Support

- **Currently supported:** `giwaSepolia` (testnet)
- **Mainnet:** not yet available

```typescript
import { giwaSepolia } from 'viem/chains';

const client = createGIWAClient({
  account,
  chain: giwaSepolia, // default, can be omitted
});
```

GIWA Chain is an OP Stack L2. **The write actions do not estimate the full fee for you:**
`transferEth` and the others estimate L2 gas only, and the L1 data fee is charged by the
protocol on top of it. When you need the full cost of a **plain transaction** (an EOA
client) before sending, call viem's OP Stack actions on `client.publicClient`:

```typescript
import { parseEther } from 'viem';
import { estimateTotalFee, estimateL1Fee } from 'viem/op-stack';

const request = {
  account: client.address,
  chain: client.chain,
  to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const,
  value: parseEther('0.01'),
};
// L2 execution fee + L1 data fee + operator fee, in wei — do not add the operator fee again
const totalFee = await estimateTotalFee(client.publicClient, request);
const l1Fee = await estimateL1Fee(client.publicClient, request);
```

Import them from `viem/op-stack` and pass the client, as above: `client.publicClient` is
typed as a plain `PublicClient`, so `client.publicClient.estimateTotalFee(...)` does not
type-check even though the client is extended with `publicActionsL2` at runtime.

This estimates a transaction from `client.address` itself. A smart-account call is a
UserOperation with its own gas (verification, pre-verification, paymaster); estimate that
with the bundler (`bundlerClient.estimateUserOperationGas`), not with this.

`diagnoseTransaction` reports what this L2 transaction was charged — L2 execution fee,
L1 data fee, and operator fee. Its `totalCostWei` counts only the fees it could read: when
`effectiveGasPrice`, `l1Fee`, or `operatorFee` is `null`, that fee is missing from the total.
For a deposit (type `0x7e`) it is not the cost of the deposit: the gas paid to submit it is
on the original L1 transaction — check that receipt.

### Flashblocks

GIWA RPC nodes serve [Flashblocks](https://docs.giwa.io/network-information/flashblocks)
preconfirmations: a receipt arrives within ~200ms, before the block containing it is
sealed. The receipt that `transferEth`, `writeContract`, and the other write actions
return is therefore usually a preconfirmation. It is weaker than an `unsafe` block —
do not treat it as final.

```typescript
import { getReceiptInclusion } from '@giwa-io/core';
import { giwaSepoliaPreconf } from 'viem/chains';

const result = await transferEth(client, { to, amount: '0.01' });
await getReceiptInclusion(client, result.receipt); // 'preconfirmed' | 'sealed'

// Opt in to the Flashblocks endpoint: the receipt is checked every 200ms instead of
// once per sealed block, and reads come from the preconfirmed state. Same chain id; the endpoint is rate limited. A custom
// rpcUrl must itself serve Flashblocks.
const fast = createGIWAClient({ account, chain: giwaSepoliaPreconf });
```

`getReceiptInclusion` checks whether *this receipt's* block hash resolves to a block. A
preconfirmed receipt stays `'preconfirmed'` even after a block at its height seals —
fetch the receipt again for the sealed result. A failed lookup is `TX_QUERY_FAILED` (the
viem error in `cause`, its URL kept out of `message`).

`getTransaction` reports `inclusion: 'preconfirmed'` instead of failing on the unsealed
block, and `diagnoseTransaction` waits up to 5 seconds in total for the block to seal.

The default public RPC is rate limited and not meant for production; pass `rpcUrl` from
a [node provider](https://docs.giwa.io/tools/node-providers) for sustained use.

## Contributing, security, and license

- Contributions are welcome — see the [contributing guide](https://github.com/giwa-io/giwa-yeonjang/blob/main/.github/CONTRIBUTING.md).
- Report security vulnerabilities privately, as described in the [security policy](https://github.com/giwa-io/giwa-yeonjang/blob/main/SECURITY.md).
- Release notes: [CHANGELOG](https://github.com/giwa-io/giwa-yeonjang/blob/main/CHANGELOG.md).
- Licensed under the [MIT License](LICENSE).
