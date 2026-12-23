import type { Abi, Address, Chain, Hex } from 'viem';
import { isAddress, parseAbiItem } from 'viem';
import { getExplorerApiUrl } from '../../resources/explorer';
import { matchWellKnownAbi } from '../../resources/well-known-abi';

/**
 * Per-request timeout for explorer and 4byte lookups.
 *
 * Node's fetch defaults to a 300s header/body timeout, which would stall a CLI
 * invocation for five minutes on an unresponsive endpoint. ABI resolution is a
 * convenience step — returning null quickly beats blocking the caller.
 */
const FETCH_TIMEOUT_MS = 8_000;

/** Maximum proxy hops to follow. Bounds both request count and total latency. */
const MAX_PROXY_DEPTH = 2;

/**
 * Maximum 4byte pages to walk when looking for the oldest signature.
 *
 * The API paginates, and the oldest entry sits last (results come newest-first), so
 * a selector with more registrations than fit on one page hides the entry we want.
 * `ordering=id` is not honoured — verified against the live API — so pages have to
 * be walked. Three is enough for every selector observed (the busiest, `0x00000000`,
 * returns 49 on one page) while keeping a bad or hostile endpoint from turning one
 * lookup into an unbounded crawl.
 */
const MAX_4BYTE_PAGES = 3;

/** 4-byte function selector: `0x` + exactly 8 hex chars. */
const SELECTOR_RE = /^0x[0-9a-fA-F]{8}$/;

export interface ResolveABIOptions {
  chain?: Chain;
  /** 4-byte selector (e.g. slice(input, 0, 4)) for 4byte.directory fallback. */
  calldataSelector?: Hex;
}

interface BlockscoutContractResponse {
  is_verified: boolean;
  abi: Abi | null;
  name: string;
  /** Present when Blockscout detects a proxy pattern (Transparent / UUPS / Beacon). */
  implementations?: Array<{ address_hash: Address; name: string }>;
}

/** Parse a 4byte signature, including nested tuples and tuple arrays. */
function parseTextSignatureToAbi(textSig: string): Abi[number] | null {
  if (!/^\w+\(.*\)$/.test(textSig)) return null;
  try {
    // Splitting on commas loses tuple boundaries and their components. Let
    // viem validate and parse the same ABI grammar used by the decoder.
    const item = parseAbiItem(`function ${textSig}`);
    if (item.type !== 'function') return null;
    return {
      ...item,
      inputs: item.inputs.map((input, i) => ({ ...input, name: `arg${i}` })),
      outputs: [],
      stateMutability: 'nonpayable',
    };
  } catch {
    // An invalid third-party signature is an unavailable ABI, not a query error.
    return null;
  }
}

/**
 * Accept a 4byte pagination link only if it points at 4byte, and force HTTPS.
 *
 * `next` is data from a third party, so it is treated as untrusted: a redirected or
 * tampered response could otherwise send the next request anywhere. The API returns
 * these links as `http://` (verified against the live API), so the scheme is
 * rewritten rather than required — refusing plain HTTP outright would silently
 * disable pagination.
 */
function safeNextPageUrl(next: unknown): string | null {
  if (typeof next !== 'string') return null;
  try {
    const url = new URL(next);
    if (url.hostname !== 'www.4byte.directory') return null;
    url.protocol = 'https:';
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Fetch the oldest signature 4byte holds for a selector, walking pages if needed.
 *
 * 4byte.directory accepts submissions from anyone, and its API returns results
 * newest-first. Attackers register signatures that collide with well-known
 * selectors, so the newest entry is routinely a decoy: `0x2e1a7d4d` returns
 * `OwnerTransferV7b711143(uint256)` before `withdraw(uint256)`, and `0x40c10f19`
 * returns `cat642998653(address,uint256)` before `mint(address,uint256)`.
 *
 * Re-deriving the selector does not separate them — a submission only appears under
 * a selector because it hashes to it, so every candidate matches by construction.
 * The usable signal is registration order: the lowest `id` was catalogued first,
 * before anyone had a reason to squat it.
 *
 * Because results are newest-first, the oldest entry sits on the *last* page. A
 * selector with more registrations than fit on one page would otherwise yield only
 * decoys, so pages are walked. `ordering=id` is not honoured (verified against the
 * live API), which is why this cannot be a single request.
 *
 * The walk stops early on three conditions — the page cap {@link MAX_4BYTE_PAGES},
 * a non-OK response, or a network/parse failure — and in every case returns the
 * oldest entry seen so far rather than nothing. A timeout on page 2 therefore still
 * yields page 1's candidate, which is what a single-page implementation would have
 * returned. The cap keeps a hostile endpoint from turning one lookup into an
 * unbounded crawl.
 *
 * This is a heuristic, which is why 4byte sits last in the resolution order, after
 * Blockscout's verified ABI and the well-known registry.
 */
/**
 * Extract well-formed `{ id, text_signature }` entries from a 4byte page.
 *
 * The response is third-party data, so its shape cannot be assumed: `results` may be
 * absent, a non-array, or hold nulls. Reading through it unchecked turns any of those
 * into a TypeError, and one thrown from a later page would discard the candidate an
 * earlier page already produced. Anything unexpected is skipped instead.
 */
function readSignatureEntries(data: unknown): Array<{ id: number; text_signature: string }> {
  if (typeof data !== 'object' || data === null) return [];
  const results = (data as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];

  const entries: Array<{ id: number; text_signature: string }> = [];
  for (const item of results) {
    if (typeof item !== 'object' || item === null) continue;
    const { id, text_signature: textSignature } = item as {
      id?: unknown;
      text_signature?: unknown;
    };
    if (typeof id !== 'number' || !Number.isFinite(id)) continue;
    if (typeof textSignature !== 'string' || textSignature === '') continue;
    entries.push({ id, text_signature: textSignature });
  }
  return entries;
}

async function fetchOldest4byteSignature(selector: Hex): Promise<string | null> {
  let url: string | null =
    `https://www.4byte.directory/api/v1/signatures/?hex_signature=${encodeURIComponent(selector)}`;
  let best: { id: number; text_signature: string } | null = null;

  for (let page = 0; page < MAX_4BYTE_PAGES && url; page += 1) {
    let nextUrl: string | null;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok) break;
      const data: unknown = await response.json();

      // Parsing and shape-reading both happen inside the try: a network failure and a
      // malformed body are the same thing here — this page yielded nothing usable —
      // and neither may discard what an earlier page found.
      for (const entry of readSignatureEntries(data)) {
        if (!best || entry.id < best.id) best = entry;
      }
      nextUrl = safeNextPageUrl((data as { next?: unknown })?.next);
    } catch {
      // Walking further is pointless once a request fails, so stop and use what we
      // have — which is what the single-page implementation would have returned.
      break;
    }
    url = nextUrl;
  }

  return best ? best.text_signature : null;
}

/**
 * Internal recursive implementation. `depth` limits proxy chain traversal to 2 hops.
 *
 * Resolution order for each address:
 *  1. Blockscout: if `implementations[]` present → proxy detected → recurse into impl ABI
 *  2. Blockscout: if is_verified → return contract's own ABI
 *  3. Well-known ABI registry: match calldataSelector against ERC-20/721/1155
 *  4. 4byte.directory: if calldataSelector provided → return minimal function ABI
 */
async function resolveABIInternal(
  address: Address,
  options: ResolveABIOptions,
  depth: number,
): Promise<Abi | null> {
  // 1. Try Blockscout
  try {
    const explorerUrl = options.chain ? getExplorerApiUrl(options.chain) : undefined;
    if (explorerUrl) {
      // `address` reaches this function from two untrusted sources: resolveABI is a
      // public export, and the proxy hop below feeds it a value out of a Blockscout
      // response. Interpolating it unchecked lets a crafted string escape the API
      // path — "../../../../admin" resolves to <host>/admin.
      //
      // `strict: false` checks the shape without EIP-55 checksum validation: RPCs
      // and explorers return all-lowercase addresses, which are legitimate, and the
      // explorer treats the path case-insensitively anyway.
      if (!isAddress(address, { strict: false })) return null;
      const response = await fetch(`${explorerUrl}/smart-contracts/${address}`, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (response.ok) {
        const data = (await response.json()) as BlockscoutContractResponse;

        // Proxy detection: Blockscout surfaces Transparent / UUPS / Beacon proxies via
        // the `implementations` field — no need to read EIP-1967 slots manually.
        if (depth < MAX_PROXY_DEPTH && data.implementations && data.implementations.length > 0) {
          const implAddress = data.implementations[0].address_hash;
          // The explorer response is outside our trust boundary, so the next hop's
          // address is checked before it becomes part of a URL. `strict: false`
          // checks the shape only — explorers and RPCs return all-lowercase
          // addresses, which are valid but fail EIP-55 checksum validation.
          if (isAddress(implAddress, { strict: false })) {
            const implAbi = await resolveABIInternal(implAddress, options, depth + 1);
            if (implAbi) return implAbi;
            // impl fetch failed — fall through to proxy's own ABI below
          }
        }

        if (data.is_verified && data.abi && data.abi.length > 0) {
          return data.abi;
        }
      }
    }
  } catch {
    // Network error, timeout, invalid address, or malformed response —
    // fall through to well-known ABI registry and 4byte fallback
  }

  // `resolveABI` is a public export, so the `Hex` type is a compile-time hint only —
  // nothing guarantees the runtime value is a 4-byte selector. An unchecked value is
  // interpolated into the 4byte query, where "0x12345678&page_size=1" would be parsed
  // as a second parameter and change what the request asks for. Shape-check once here
  // and skip both selector-driven fallbacks if it fails.
  //
  // The `typeof` test must come first: `RegExp.prototype.test` coerces its argument via
  // ToString, which throws for a Symbol and re-throws whatever a hostile `toString()`
  // throws. This line sits outside the try above, so either would escape `resolveABI`
  // and break its documented "never throws" contract. ToString also *launders* some
  // non-strings into valid selectors — `["0xa9059cbb"]` stringifies to `0xa9059cbb` and
  // would resolve to the ERC-20 `transfer` ABI.
  const selector =
    typeof options.calldataSelector === 'string' && SELECTOR_RE.test(options.calldataSelector)
      ? options.calldataSelector
      : undefined;

  // 2. Try well-known ABI registry (ERC-20, ERC-721, ERC-1155)
  if (selector) {
    const wellKnown = matchWellKnownAbi(selector);
    if (wellKnown) return wellKnown;
  }

  // 3. Try 4byte.directory fallback
  if (selector) {
    try {
      const oldest = await fetchOldest4byteSignature(selector);
      if (oldest) {
        const abiItem = parseTextSignatureToAbi(oldest);
        if (abiItem) return [abiItem];
      }
    } catch {
      // Network error, timeout, or malformed response — return null
    }
  }

  return null;
}

/**
 * Resolve ABI for a contract address.
 *
 * 1st: Blockscout verified contract ABI (with automatic proxy → implementation traversal)
 * 2nd: Well-known ABI registry (ERC-20, ERC-721, ERC-1155 by selector match)
 * 3rd: 4byte.directory function signature (when calldataSelector provided)
 * Returns null on failure — never throws.
 */
export async function resolveABI(
  address: Address | null,
  options: ResolveABIOptions = {},
): Promise<Abi | null> {
  if (!address) return null;
  return resolveABIInternal(address, options, 0);
}
