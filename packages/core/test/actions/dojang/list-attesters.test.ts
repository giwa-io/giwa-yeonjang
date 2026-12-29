import { describe, it, expect, vi, afterEach } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, pad, toEventSelector, zeroAddress } from 'viem';
import type { Hex } from 'viem';
import { giwaSepolia } from 'viem/chains';

import { GIWAError, GIWAErrorCode, DOJANG_ATTESTER_IDS, listDojangAttesters } from '@giwa-io/core';
import { dojangAttesterBookAbi } from '../../../src/actions/dojang/abi';
import { getDojangAddresses } from '../../../src/resources/dojang';
import { createMockReadClient } from '../../helpers/mock-transport';

const EXPLORER = 'https://sepolia-explorer.giwa.io/api/v2';
const ADDRS = getDojangAddresses(giwaSepolia)!;

const T = {
  registered: toEventSelector('AttesterRegistered(bytes32,address)'),
  allowed: toEventSelector('AttesterAllowed(address)'),
  removed: toEventSelector('AttesterRemoved(address)'),
};

const UPBIT_OLD = '0x4097bF3Cb731AEB3E501b910B33B2aF9Fa68E388';
const UPBIT = '0x09B170CA2A006081042992bCE7379B85a02149C6';
const FAUCET = '0x63CCe2b569A7bC35895ee24306c1512fefc06121';
const UNNAMED_ID = ('0x' + 'a4'.repeat(32)) as Hex;
const UNNAMED = '0xb7061879AB74BD9db520Be71b36eEC9BF512D5Cd';
const RETIRED_ID = ('0x' + '35'.repeat(32)) as Hex;

const topicOf = (address: string) => pad(address.toLowerCase() as Hex, { size: 32 });

/** Explorer log item as Blockscout returns it: unused topic slots are null. */
function log(block: number, topics: Hex[], index = 0) {
  return {
    block_number: block,
    index,
    block_timestamp: `2026-01-01T00:00:${String(block % 60).padStart(2, '0')}Z`,
    topics: [...topics, ...Array(4 - topics.length).fill(null)],
  };
}

function explorer(byAddress: Record<string, unknown[]>, pages: Record<string, unknown> = {}) {
  return vi.fn(async (url: string) => {
    const match = /\/addresses\/(0x[0-9a-fA-F]{40})\/logs(\?.*)?$/.exec(url);
    const key = match ? `${match[1].toLowerCase()}${match[2] ?? ''}` : url;
    const body = pages[key] ?? { items: byAddress[match?.[1].toLowerCase() ?? ''] ?? [], next_page_params: null };
    return { ok: true, status: 200, json: async () => body } as Response;
  });
}

/** Book state: attester ID → currently registered address. */
function chainWith(current: Record<string, string>) {
  return createMockReadClient({
    eth_call: (call) => {
      const { data } = call as { data: Hex };
      const { args } = decodeFunctionData({ abi: dojangAttesterBookAbi, data });
      const id = String(args![0]).toLowerCase();
      return encodeAbiParameters([{ type: 'address' }], [(current[id] ?? zeroAddress) as Hex]);
    },
  });
}

const BOOK = ADDRS.dojangAttesterBook.toLowerCase();
const R = {
  address: ADDRS.resolvers.address.toLowerCase(),
  balance: ADDRS.resolvers.balance.toLowerCase(),
  balanceRoot: ADDRS.resolvers.balanceRoot.toLowerCase(),
  verifyCode: ADDRS.resolvers.verifyCode.toLowerCase(),
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('listDojangAttesters', () => {
  it('lists registered attesters with their current address, name, and Dojang types', async () => {
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [
        // Newest first, as the explorer returns them. UPBIT was re-registered.
        log(300, [T.registered, UNNAMED_ID, topicOf(UNNAMED)]),
        log(200, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)]),
        log(150, [T.registered, DOJANG_ATTESTER_IDS.TESTNET_FAUCET, topicOf(FAUCET)]),
        log(100, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT_OLD)]),
      ],
      [R.address]: [log(210, [T.allowed, topicOf(UPBIT)]), log(160, [T.allowed, topicOf(FAUCET)])],
      [R.balance]: [log(211, [T.allowed, topicOf(UPBIT)])],
      [R.balanceRoot]: [],
      // Allowed, then removed: the replay must run in chain order to end up removed.
      [R.verifyCode]: [log(320, [T.removed, topicOf(UNNAMED)]), log(310, [T.allowed, topicOf(UNNAMED)])],
    }));
    const client = chainWith({
      [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT,
      [DOJANG_ATTESTER_IDS.TESTNET_FAUCET]: FAUCET,
      [UNNAMED_ID]: UNNAMED,
    });

    const list = await listDojangAttesters(client);

    expect(list.map((a) => a.name)).toEqual(['upbit', 'testnet-faucet', null]);
    const [upbit, faucet, unnamed] = list;
    expect(upbit).toMatchObject({
      attesterId: DOJANG_ATTESTER_IDS.UPBIT_KOREA,
      address: UPBIT,
      dojangTypes: ['address', 'balance'],
      registeredAtBlock: 200n,
    });
    expect(faucet).toMatchObject({ address: FAUCET, dojangTypes: ['address'] });
    expect(unnamed).toMatchObject({ attesterId: UNNAMED_ID, address: UNNAMED, dojangTypes: [] });
  });

  it("fails with DOJANG_QUERY_FAILED when the book's getAttester call fails on the RPC", async () => {
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [log(40, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])],
    }));
    const client = createMockReadClient({
      eth_call: () => { throw Object.assign(new Error('header not found'), { code: -32000 }); },
    });
    await expect(listDojangAttesters(client)).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: expect.stringContaining('Attester listing failed'),
    });
  });

  it('keeps at most 4 getAttester calls in flight, however many ids are registered', async () => {
    const ids = Array.from({ length: 11 }, (_, i) => ('0x' + (i + 1).toString(16).padStart(64, '0')) as Hex);
    vi.stubGlobal('fetch', explorer({ [BOOK]: ids.map((id, i) => log(100 - i, [T.registered, id, topicOf(UPBIT)])) }));
    let inFlight = 0;
    let peak = 0;
    const client = createMockReadClient({
      eth_call: async (call) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        const { data } = call as { data: Hex };
        decodeFunctionData({ abi: dojangAttesterBookAbi, data });
        return encodeAbiParameters([{ type: 'address' }], [UPBIT as Hex]);
      },
    });
    const list = await listDojangAttesters(client);
    expect(list).toHaveLength(11);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it('starts no getAttester call after one failed — only the ones already in flight finish', async () => {
    const ids = Array.from({ length: 11 }, (_, i) => ('0x' + (i + 1).toString(16).padStart(64, '0')) as Hex);
    vi.stubGlobal('fetch', explorer({ [BOOK]: ids.map((id, i) => log(100 - i, [T.registered, id, topicOf(UPBIT)])) }));
    let started = 0;
    const client = createMockReadClient({
      eth_call: async () => {
        if (++started === 1) throw Object.assign(new Error('rate limited'), { code: -32000 });
        await new Promise((resolve) => setTimeout(resolve, 10));
        return encodeAbiParameters([{ type: 'address' }], [UPBIT as Hex]);
      },
    });
    await expect(listDojangAttesters(client)).rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_QUERY_FAILED });
    // The three in flight beside the failed one settle; none of the other seven starts.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(started).toBe(4);
  });

  it('fails the whole listing when one getAttester call fails', async () => {
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [
        log(50, [T.registered, RETIRED_ID, topicOf(UNNAMED)]),
        log(40, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)]),
      ],
    }));
    let calls = 0;
    const client = createMockReadClient({
      eth_call: () => {
        if (++calls === 2) throw Object.assign(new Error('rate limited'), { code: -32000 });
        return encodeAbiParameters([{ type: 'address' }], [UPBIT as Hex]);
      },
    });
    await expect(listDojangAttesters(client)).rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_QUERY_FAILED });
  });

  it('reports an unregistered ID with a null address and sorts it last', async () => {
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [
        log(50, [T.registered, RETIRED_ID, topicOf(UNNAMED)]),
        log(40, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)]),
      ],
    }));
    const client = chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT });

    const list = await listDojangAttesters(client);

    expect(list.at(-1)).toMatchObject({ attesterId: RETIRED_ID, address: null, dojangTypes: [] });
  });

  it('skips logs of events the listing does not use, whatever their other fields', async () => {
    const OWNERSHIP = toEventSelector('OwnershipTransferred(address,address)');
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [
        { block_number: 'x', topics: [OWNERSHIP, 'not-hex'] },
        log(10, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)]),
      ],
    }));

    const list = await listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT }));
    expect(list).toHaveLength(1);
  });

  it.each([
    ['a registration with an invalid block number', { block_number: 'x', topics: [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT), null] }],
    ['a registration without the attester ID', { block_number: 31, topics: [T.registered, null, null, null] }],
    ['a registration with a non-hex topic', { block_number: 2, topics: [T.registered, 'not-hex', null, null] }],
    ['a registration whose ID slot is null (the address must not slide into it)', { block_number: 31, topics: [T.registered, null, topicOf(UPBIT), null] }],
    ['a registration with a negative log index', { block_number: 31, index: -1, topics: [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT), null] }],
    ['a registration with a fractional log index', { block_number: 31, index: 1.5, topics: [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT), null] }],
    ['an entry that is not an object', null],
    ['an entry without topics', { block_number: 1, topics: 'nope' }],
  ])('fails on %s rather than return a list missing it', async (_label, entry) => {
    // The bad entry may be the only registration of an attester: skipping it
    // would drop that attester from an `ok: true` result.
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [entry, log(10, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])],
    }));
    await expect(listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT })))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_QUERY_FAILED, message: expect.stringContaining('would be incomplete') });
  });

  it('fails when two logs in a block share a log index', async () => {
    // Allowed(0) and Removed(0): which came first is unknown, so whether the
    // attester is still allowed is unknown.
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [log(10, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])],
      [R.address]: [
        log(50, [T.removed, topicOf(UPBIT)], 0),
        log(50, [T.allowed, topicOf(UPBIT)], 0),
      ],
    }));
    await expect(listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT })))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_QUERY_FAILED, message: expect.stringContaining('contradicts') });
  });

  it('fails on an allow/remove event whose address topic is not zero-padded', async () => {
    // The low 20 bytes are UPBIT, but the upper 12 are not zero: not an ABI
    // address. Reading them anyway would remove UPBIT's type.
    const badTopic = ('0x' + 'ff'.repeat(12) + UPBIT.slice(2).toLowerCase()) as Hex;
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [log(10, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])],
      [R.address]: [log(60, [T.removed, badTopic], 1), log(50, [T.allowed, topicOf(UPBIT)], 0)],
    }));
    await expect(listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT })))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_QUERY_FAILED });
  });

  it.each([
    ['an empty object', {}],
    ['an index that is an object', { block_number: 19, index: { n: 0 }, items_count: 50 }],
    ['no index', { block_number: 19, items_count: 50 }],
    ['a negative block number', { block_number: -1, index: 0 }],
  ])('fails on a next_page_params cursor with %s rather than request another page', async (_label, cursor) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ items: [log(10, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])], next_page_params: cursor }),
    }) as Response));
    await expect(listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT }))).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: expect.stringContaining('next_page_params'),
    });
  });

  it('fails on an allow/remove event without the attester address', async () => {
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [log(10, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])],
      [R.address]: [{ block_number: 41, index: 0, topics: [T.removed, null, null, null] }],
    }));
    await expect(listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT })))
      .rejects.toMatchObject({ code: GIWAErrorCode.DOJANG_QUERY_FAILED });
  });

  it('follows next_page_params', async () => {
    const fetchMock = explorer({}, {
      [BOOK]: {
        items: [log(20, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])],
        next_page_params: { block_number: 19, index: 0 },
      },
      [`${BOOK}?block_number=19&index=0`]: {
        items: [log(5, [T.registered, DOJANG_ATTESTER_IDS.TESTNET_FAUCET, topicOf(FAUCET)])],
        next_page_params: null,
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    const list = await listDojangAttesters(chainWith({
      [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT,
      [DOJANG_ATTESTER_IDS.TESTNET_FAUCET]: FAUCET,
    }));

    expect(list.map((a) => a.name)).toEqual(['upbit', 'testnet-faucet']);
    expect(fetchMock).toHaveBeenCalledWith(`${EXPLORER}/addresses/${ADDRS.dojangAttesterBook}/logs?block_number=19&index=0`, expect.anything());
  });

  it('tolerates sparse explorer fields and orders same-block events by log index', async () => {
    const fetchMock = explorer({}, {
      [BOOK]: {
        items: [
          // No index / timestamp: defaults apply instead of rejecting the entry.
          { block_number: 30, topics: [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT), null] },
        ],
        // The cursor goes back to the explorer as is.
        next_page_params: { block_number: 29, index: 3, items_count: 50 },
      },
      [`${BOOK}?block_number=29&index=3&items_count=50`]: { items: [], next_page_params: null },
      [R.address]: {
        items: [
          // Same block: removed (index 1) after allowed (index 0) → ends removed.
          log(40, [T.removed, topicOf(UPBIT)], 1),
          log(40, [T.allowed, topicOf(UPBIT)], 0),
        ],
        next_page_params: null,
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    const [upbit] = await listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT }));

    expect(upbit).toMatchObject({ registeredAtBlock: 30n, registeredAt: null, dojangTypes: [] });
    expect(fetchMock).toHaveBeenCalledWith(`${EXPLORER}/addresses/${ADDRS.dojangAttesterBook}/logs?block_number=29&index=3&items_count=50`, expect.anything());
  });

  it('lists the latest registration first when a block spans explorer pages', async () => {
    const otherId = ('0x' + 'b7'.repeat(32)) as Hex;
    vi.stubGlobal('fetch', explorer({}, {
      [BOOK]: {
        items: [log(20, [T.registered, otherId, topicOf(FAUCET)], 8)],
        next_page_params: { block_number: 20, index: 8 },
      },
      [`${BOOK}?block_number=20&index=8`]: {
        items: [log(20, [T.registered, UNNAMED_ID, topicOf(UNNAMED)], 3)],
        next_page_params: null,
      },
    }));

    const list = await listDojangAttesters(chainWith({ [UNNAMED_ID]: UNNAMED, [otherId]: FAUCET }));
    expect(list.map((a) => a.attesterId)).toEqual([otherId, UNNAMED_ID]);
  });

  it('orders active attesters by most recent registration when neither is named', async () => {
    const OTHER_ID = ('0x' + 'b7'.repeat(32)) as Hex;
    const OTHER = '0x14778aabe7A22D06d8396a855db8C3923c2c0AB5';
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [
        log(10, [T.registered, UNNAMED_ID, topicOf(UNNAMED)]),
        log(20, [T.registered, OTHER_ID, topicOf(OTHER)]),
      ],
    }));

    const list = await listDojangAttesters(chainWith({ [UNNAMED_ID]: UNNAMED, [OTHER_ID]: OTHER }));
    expect(list.map((a) => a.attesterId)).toEqual([OTHER_ID, UNNAMED_ID]);
  });

  it('fails rather than return a truncated history when pages run past the cap', async () => {
    // Every page points to another one: after MAX_LOG_PAGES (10) the history is
    // still incomplete, and a partial list would look like a complete one.
    const endless = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        items: [log(1, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])],
        next_page_params: { block_number: 1, index: 0 },
      }),
    }) as Response);
    vi.stubGlobal('fetch', endless);

    await expect(listDojangAttesters(chainWith({}))).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: expect.stringContaining('would be incomplete'),
    });
  });

  it('keeps chain order for same-block events that have no log index', async () => {
    // Explorer order is newest first: Removed (later) is listed before Allowed.
    // Without an index both sort equal, so the reversal to chain order decides —
    // replaying them the other way round would leave the attester allowed.
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [log(10, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])],
      [R.address]: [
        { block_number: 50, topics: [T.removed, topicOf(UPBIT), null, null] },
        { block_number: 50, topics: [T.allowed, topicOf(UPBIT), null, null] },
      ],
    }));

    const [upbit] = await listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT }));
    expect(upbit.dojangTypes).toEqual([]);
  });

  it('keeps explorer order within a block when the indexed logs agree with it', async () => {
    // Newest first: Removed(2), an unindexed log, Allowed(1). Reversed, the indexed
    // ones are 1 then 2 — consistent, so the reversed order is used.
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [log(10, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])],
      [R.address]: [
        { block_number: 50, index: 2, topics: [T.removed, topicOf(UPBIT), null, null] },
        { block_number: 50, topics: [T.allowed, topicOf(FAUCET), null, null] },
        { block_number: 50, index: 1, topics: [T.allowed, topicOf(UPBIT), null, null] },
      ],
    }));

    const [upbit] = await listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT }));
    expect(upbit.dojangTypes).toEqual([]);
  });

  it('fails when the explorer order within a block contradicts the log indexes', async () => {
    // Newest first would put Removed(2) before Allowed(1); here it is the other
    // way round, with an unindexed log between them. Neither order can be
    // trusted, and guessing could leave a revoked type in the list.
    vi.stubGlobal('fetch', explorer({
      [BOOK]: [log(10, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])],
      [R.address]: [
        { block_number: 50, index: 1, topics: [T.allowed, topicOf(UPBIT), null, null] },
        { block_number: 50, topics: [T.allowed, topicOf(FAUCET), null, null] },
        { block_number: 50, index: 2, topics: [T.removed, topicOf(UPBIT), null, null] },
      ],
    }));

    await expect(listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT })))
      .rejects.toMatchObject({
        code: GIWAErrorCode.DOJANG_QUERY_FAILED,
        message: expect.stringContaining('contradicts their log indexes'),
      });
  });

  it.each([
    ['no items field', { next_page_params: null }],
    ['items is not an array', { items: { 0: 'x' }, next_page_params: null }],
    ['a non-object body', 'Service Unavailable'],
  ])('fails on an HTTP 200 explorer response with %s, rather than read it as no events', async (_label, body) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => body }) as Response));
    await expect(listDojangAttesters(chainWith({}))).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: expect.stringContaining('unexpected response'),
    });
  });

  it.each([
    ['missing', {}],
    ['false', { next_page_params: false }],
    ['a string', { next_page_params: 'block_number=1' }],
    ['an array', { next_page_params: [1] }],
  ])('fails when next_page_params is %s rather than treat the page as the last one', async (_label, paging) => {
    // Ending here would drop whatever registrations the later pages hold.
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ items: [log(10, [T.registered, DOJANG_ATTESTER_IDS.UPBIT_KOREA, topicOf(UPBIT)])], ...paging }),
    }) as Response));
    await expect(listDojangAttesters(chainWith({ [DOJANG_ATTESTER_IDS.UPBIT_KOREA]: UPBIT }))).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
      message: expect.stringContaining('next_page_params'),
    });
  });

  it('accepts an empty items array as an empty history', async () => {
    vi.stubGlobal('fetch', explorer({}));
    await expect(listDojangAttesters(chainWith({}))).resolves.toEqual([]);
  });

  it('fails with DOJANG_QUERY_FAILED when the explorer errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as Response));
    await expect(listDojangAttesters(chainWith({}))).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_QUERY_FAILED,
    });
  });

  it('wraps network failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const error = await listDojangAttesters(chainWith({})).catch((e) => e);
    expect(error).toBeInstanceOf(GIWAError);
    expect(error.code).toBe(GIWAErrorCode.DOJANG_QUERY_FAILED);
  });

  it('fails with DOJANG_ADDRESS_NOT_FOUND on a chain without Dojang', async () => {
    const client = chainWith({});
    (client as { chain: unknown }).chain = { ...giwaSepolia, id: 999_999 };
    await expect(listDojangAttesters(client)).rejects.toMatchObject({
      code: GIWAErrorCode.DOJANG_ADDRESS_NOT_FOUND,
    });
  });
});
