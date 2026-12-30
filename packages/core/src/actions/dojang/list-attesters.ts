import type { Address, Hex } from 'viem';
import { BaseError, getAddress, toEventSelector, zeroAddress } from 'viem';

import type { GIWAReadClient } from '../../client/types';
import { GIWAError } from '../../errors/giwa-error';
import { GIWAErrorCode } from '../../errors/types';
import { getDojangAddresses } from '../../resources/dojang';
import { getExplorerApiUrl } from '../../resources/explorer';
import { dojangAttesterBookAbi } from './abi';
import { dojangAttesterName } from './constants';
import type { DojangAttesterInfo, DojangType } from './types';

/** Per-request deadline for explorer lookups (Node's fetch default is 300s). */
const EXPLORER_TIMEOUT_MS = 8_000;

/**
 * Page cap per contract. The attester book and each resolver had 7–30 events in
 * total when this was written, all on the first page; the cap keeps a misbehaving
 * explorer from turning one listing into an unbounded crawl.
 */
const MAX_LOG_PAGES = 10;

const TOPIC = {
  registered: toEventSelector('AttesterRegistered(bytes32,address)'),
  unregistered: toEventSelector('AttesterUnregistered(bytes32)'),
  allowed: toEventSelector('AttesterAllowed(address)'),
  removed: toEventSelector('AttesterRemoved(address)'),
};

/** Friendly names for attester IDs whose preimage is published. */

/** How many DojangAttesterBook.getAttester calls `listDojangAttesters` keeps in flight. */
const ATTESTER_LOOKUPS_AT_ONCE = 4;

interface ExplorerLog {
  topics: Hex[];
  blockNumber: bigint;
  /** Position in the block; null when the explorer omits it. */
  logIndex: number | null;
  timestamp: string | null;
}

const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;

/** Events the listing is built from; a lost one changes the result. */
const CONSUMED = new Set<Hex>([TOPIC.registered, TOPIC.allowed, TOPIC.removed]);

/**
 * Read one page of explorer logs.
 *
 * The explorer is a separate service from the chain, so its JSON is checked
 * rather than assumed. Logs of other events are skipped. A log that cannot be
 * read is not: if it is (or might be) one of the events the listing is built
 * from, skipping it would return a history with a registration or an
 * allow/remove missing — a wrong list with `ok: true`.
 *
 * @returns The logs, or why the page cannot be trusted: no `items` array at all
 *   (not an empty history), an entry whose event cannot be told, or a consumed
 *   event with a bad block number or topic.
 */
function readLogs(data: unknown): { logs: ExplorerLog[] } | { problem: string } {
  const items = (data as { items?: unknown })?.items;
  if (!Array.isArray(items)) return { problem: 'an unexpected response' };
  const logs: ExplorerLog[] = [];
  for (const item of items) {
    const { topics, block_number: block, index, block_timestamp: ts } =
      (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    const signature = Array.isArray(topics) ? topics[0] : undefined;
    if (typeof signature !== 'string' || !BYTES32_RE.test(signature)) {
      return { problem: 'a log entry whose event cannot be read' };
    }
    const eventTopic = signature.toLowerCase() as Hex;
    if (!CONSUMED.has(eventTopic)) continue;

    // Check topics where they are, not after dropping nulls: with topics[1] null,
    // filtering would move the attester address of AttesterRegistered into the
    // ID slot. Every consumed event has its subject (attester ID or address) in
    // topics[1]; any other topic present must still be bytes32.
    const all = topics as unknown[];
    const subject = all[1];
    const topicsValid = all.every((t) => t === null || (typeof t === 'string' && BYTES32_RE.test(t)));
    const validBlock = typeof block === 'number' && Number.isSafeInteger(block) && block >= 0;
    // An index is optional, but one that is present must be a position in the
    // block — a negative one would sort an event before the ones it follows.
    const validIndex = index === undefined || index === null
      || (typeof index === 'number' && Number.isSafeInteger(index) && index >= 0);
    if (typeof subject !== 'string' || !topicsValid || !validBlock || !validIndex) {
      return { problem: 'a malformed attester event' };
    }
    // AttesterAllowed / AttesterRemoved index an address: the upper 12 bytes must
    // be zero. Reading the low 20 bytes of anything else could remove (or add) a
    // real attester's type on the strength of a malformed topic.
    if (eventTopic !== TOPIC.registered && !ADDRESS_TOPIC_RE.test(subject)) {
      return { problem: 'a malformed attester event' };
    }
    logs.push({
      topics: [eventTopic, subject as Hex],
      blockNumber: BigInt(block as number),
      logIndex: typeof index === 'number' ? index : null,
      timestamp: typeof ts === 'string' ? ts : null,
    });
  }
  return { logs };
}

async function fetchLogs(explorerUrl: string, address: Address): Promise<ExplorerLog[]> {
  const logs: ExplorerLog[] = [];
  let query = '';
  let complete = false;
  for (let page = 0; page < MAX_LOG_PAGES; page += 1) {
    const response = await fetch(`${explorerUrl}/addresses/${address}/logs${query}`, {
      signal: AbortSignal.timeout(EXPLORER_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new GIWAError({
        code: GIWAErrorCode.DOJANG_QUERY_FAILED,
        message: `Explorer API returned ${response.status} while listing attesters.`,
        details: { status: response.status, address },
      });
    }
    const data: unknown = await response.json();
    const page = readLogs(data);
    if ('problem' in page) {
      throw new GIWAError({
        code: GIWAErrorCode.DOJANG_QUERY_FAILED,
        message: `Explorer API returned ${page.problem} while listing attesters; the list would be incomplete.`,
        details: { address },
      });
    }
    logs.push(...page.logs);

    // Only an explicit null marks the last page (that is what Blockscout sends).
    // A missing or odd value would otherwise end the history early — later
    // registrations or allow/remove events silently dropped.
    const next = (data as { next_page_params?: unknown }).next_page_params;
    if (next === null) {
      complete = true;
      break;
    }
    // The cursor Blockscout returns for address logs is
    // { block_number, index, items_count } — all non-negative integers. Anything
    // else is not sent on: dropping a field silently (an object `index`, say)
    // could fetch a different page whose `null` cursor then reads as "done".
    if (!isLogCursor(next)) {
      throw new GIWAError({
        code: GIWAErrorCode.DOJANG_QUERY_FAILED,
        message: 'Explorer API returned no valid next_page_params while listing attesters; the list would be incomplete.',
        details: { address },
      });
    }
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(next)) params.set(key, String(value));
    query = `?${params.toString()}`;
  }
  // Stopping at the cap would return a partial history as if it were complete:
  // a missing registration drops an attester, and a missing allow/remove event
  // reports the wrong Dojang types. Fail instead.
  if (!complete) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: `More than ${MAX_LOG_PAGES} pages of events for ${address}; the attester list would be incomplete.`,
      details: { address, maxPages: MAX_LOG_PAGES },
    });
  }

  const ordered = toChainOrder(logs);
  if (!ordered) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: `Explorer returned events for ${address} in an order that contradicts their log indexes.`,
      details: { address },
    });
  }
  return ordered;
}

/**
 * Put explorer logs (newest first) in chain order, one rule per block.
 *
 * - Every log in the block has an index: sort by it.
 * - Some do not: keep the explorer's order, reversed — but only if the logs that
 *   do have an index already appear in increasing order. Mixing the two rules
 *   in one comparator is not a consistent ordering, and the sort could then
 *   replay a later `AttesterRemoved` before the `AttesterAllowed` it undoes.
 *
 * @returns `null` when the explorer's order contradicts the known indexes.
 */
function toChainOrder(logs: ExplorerLog[]): ExplorerLog[] | null {
  // Stable sort by block only, so logs within a block stay in reversed order.
  const byBlock = [...logs].reverse().sort((a, b) =>
    a.blockNumber === b.blockNumber ? 0 : a.blockNumber < b.blockNumber ? -1 : 1);

  const ordered: ExplorerLog[] = [];
  for (let start = 0; start < byBlock.length;) {
    let end = start + 1;
    while (end < byBlock.length && byBlock[end].blockNumber === byBlock[start].blockNumber) end += 1;
    const block = byBlock.slice(start, end);
    if (block.every((log) => log.logIndex !== null)) {
      block.sort((a, b) => a.logIndex! - b.logIndex!);
      // Two logs cannot share a position; the order between them is unknown.
      if (block.some((log, k) => k > 0 && log.logIndex === block[k - 1].logIndex)) return null;
    } else {
      const known = block.flatMap((log) => (log.logIndex === null ? [] : [log.logIndex]));
      if (known.some((index, k) => k > 0 && index <= known[k - 1])) return null;
    }
    ordered.push(...block);
    start = end;
  }
  return ordered;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** A Blockscout address-logs cursor: integer `block_number` and `index`, primitives only. */
function isLogCursor(next: unknown): next is Record<string, string | number | boolean> {
  if (typeof next !== 'object' || next === null || Array.isArray(next)) return false;
  const cursor = next as Record<string, unknown>;
  return isNonNegativeInteger(cursor.block_number)
    && isNonNegativeInteger(cursor.index)
    && (cursor.items_count === undefined || isNonNegativeInteger(cursor.items_count))
    && Object.values(cursor).every((v) => ['string', 'number', 'boolean'].includes(typeof v));
}

/** An indexed `address` topic: 12 zero bytes, then the 20-byte address. */
const ADDRESS_TOPIC_RE = /^0x0{24}[0-9a-fA-F]{40}$/;

/** Address from an indexed `address` topic (left-padded to 32 bytes). */
function topicAddress(topic: Hex): Address {
  return getAddress(`0x${topic.slice(-40)}`);
}

/**
 * List the Dojang attesters registered on the chain.
 *
 * Three sources, each used for what it is authoritative for:
 * - **Attester IDs** come from `AttesterRegistered` events on the
 *   DojangAttesterBook, read through the block explorer. Full-range
 *   `eth_getLogs` is refused by the public GIWA RPC, and the book keeps no
 *   enumerable list.
 * - **Current address** for each ID is read from the book on-chain
 *   (`getAttester`), so a re-registration is reflected even if the explorer lags.
 *   `null` means the ID is not registered now.
 * - **Dojang types** an attester can issue come from each type's resolver
 *   allowlist (`AttesterAllowed` / `AttesterRemoved` events, via the explorer):
 *   the resolvers expose no getter for it.
 *
 * Only `upbit` and `testnet-faucet` have published names; other IDs are shown as
 * hex because their preimages are not public.
 *
 * The explorer indexes a few seconds behind the chain, and the addresses are
 * read from the chain, so the two are not pinned to one block. Right after an
 * attester is re-registered or its allowlist changes, the result can briefly
 * combine the new address with the old Dojang types; list again a few seconds
 * later. `--preconf` does not help here: the explorer only indexes sealed blocks.
 *
 * @throws {@link GIWAError} `DOJANG_ADDRESS_NOT_FOUND` when the chain has no
 *   Dojang deployment, `DOJANG_QUERY_FAILED` when the explorer or RPC fails.
 */
export async function listDojangAttesters(client: GIWAReadClient): Promise<DojangAttesterInfo[]> {
  const addresses = getDojangAddresses(client.chain);
  if (!addresses) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND,
      message: `No Dojang deployment known for chain ${client.chain.id}.`,
    });
  }
  const explorerUrl = getExplorerApiUrl(client.chain);
  if (!explorerUrl) {
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: `No explorer configured for chain ${client.chain.id}; attesters are listed from explorer logs.`,
    });
  }

  try {
    const resolverEntries = Object.entries({
      address: addresses.resolvers.address,
      balance: addresses.resolvers.balance,
      'balance-root': addresses.resolvers.balanceRoot,
      'verify-code': addresses.resolvers.verifyCode,
    }) as Array<[DojangType, Address]>;

    const [bookLogs, ...resolverLogs] = await Promise.all([
      fetchLogs(explorerUrl, addresses.dojangAttesterBook),
      ...resolverEntries.map(([, address]) => fetchLogs(explorerUrl, address)),
    ]);

    // Latest registration per attester ID.
    const registrations = new Map<Hex, ExplorerLog>();
    for (const log of bookLogs) {
      if (log.topics[0] === TOPIC.registered && log.topics[1]) {
        registrations.set(log.topics[1].toLowerCase() as Hex, log);
      }
    }

    // Allowlist per Dojang type, replayed in chain order.
    const allowlists = resolverEntries.map(([type], i) => {
      const allowed = new Set<string>();
      for (const log of resolverLogs[i]) {
        if (!log.topics[1]) continue;
        const who = topicAddress(log.topics[1]).toLowerCase();
        if (log.topics[0] === TOPIC.allowed) allowed.add(who);
        else if (log.topics[0] === TOPIC.removed) allowed.delete(who);
      }
      return { type, allowed };
    });

    // One getAttester per registered id — retired ones included, so the count
    // only grows. At most ATTESTER_LOOKUPS_AT_ONCE in flight, so a rate-limited
    // RPC is not hit with all of them at once; any one failing still fails the
    // listing (it is never read as "not registered"), and no lookup starts after
    // that — the rest would only add to the load a caller retrying right away
    // sends again.
    const ids = [...registrations.keys()];
    const current: Address[] = new Array(ids.length);
    let next = 0;
    let failed = false;
    const worker = async () => {
      for (let i = next++; i < ids.length && !failed; i = next++) {
        try {
          current[i] = await client.publicClient.readContract({
            address: addresses.dojangAttesterBook,
            abi: dojangAttesterBookAbi,
            functionName: 'getAttester',
            args: [ids[i]],
          }) as Address;
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(ATTESTER_LOOKUPS_AT_ONCE, ids.length) }, worker));

    const attesters: DojangAttesterInfo[] = ids.map((attesterId, i) => {
      const address = current[i] && current[i] !== zeroAddress ? getAddress(current[i]) : null;
      const registration = registrations.get(attesterId)!;
      return {
        attesterId,
        name: dojangAttesterName(attesterId),
        address,
        dojangTypes: address
          ? allowlists.filter(({ allowed }) => allowed.has(address.toLowerCase())).map(({ type }) => type)
          : [],
        registeredAtBlock: registration.blockNumber,
        registeredAt: registration.timestamp,
      };
    });

    // Active first, named first, then most recently registered.
    return attesters.sort((a, b) =>
      Number(b.address !== null) - Number(a.address !== null)
      || Number(b.name !== null) - Number(a.name !== null)
      || (a.registeredAtBlock === b.registeredAtBlock ? 0 : a.registeredAtBlock < b.registeredAtBlock ? 1 : -1));
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: error instanceof BaseError
        ? `Attester listing failed: ${error.shortMessage}`
        : 'Failed to list Dojang attesters.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}
