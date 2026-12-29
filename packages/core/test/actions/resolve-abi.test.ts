import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Abi, Address } from 'viem';
import { decodeFunctionData, encodeFunctionData } from 'viem';
import { giwaSepolia } from 'viem/chains';

import { resolveABI } from '../../src/actions/abi/resolve-abi';
import { createMockGIWAClient } from '../helpers/mock-transport';
import { getTransaction } from '../../src/actions/transaction/get-transaction';
import type { Hash, Hex } from 'viem';

// ── Constants ──────────────────────────────────────────────────────────────

const MOCK_ADDRESS = '0x0000000071727De22E5E9d8BAf0edAc6f37da032' as Address;
const MOCK_TX_HASH = ('0x' + 'aa'.repeat(32)) as Hash;
const MOCK_BLOCK_HASH = ('0x' + 'bb'.repeat(32)) as Hash;
const MOCK_FROM = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Address;
const MOCK_TO = MOCK_ADDRESS;
// transfer(address,uint256) selector — well-known (ERC-20)
const TRANSFER_SELECTOR = '0xa9059cbb' as Hex;
// Non-well-known selector for 4byte fallback tests
const UNKNOWN_SELECTOR = '0x12345678' as Hex;

// Minimal ABI returned from Blockscout for a verified contract
const MOCK_BLOCKSCOUT_ABI: Abi = [
  {
    type: 'function',
    name: 'transfer',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
    stateMutability: 'nonpayable',
  },
];

// ── Helper: build a mock Response object ──────────────────────────────────

function mockResponse(body: unknown, ok = true): Response {
  return {
    ok,
    json: async () => body,
  } as unknown as Response;
}

// ── Mock RPC responses for getTransaction tests ───────────────────────────

function makeTxResponse(input: Hex = TRANSFER_SELECTOR + '00'.repeat(64)) {
  return {
    hash: MOCK_TX_HASH,
    blockHash: MOCK_BLOCK_HASH,
    blockNumber: '0x1' as Hex,
    from: MOCK_FROM.toLowerCase(),
    to: MOCK_TO.toLowerCase(),
    value: '0x0',
    gas: '0x5208',
    gasPrice: '0x3B9ACA00',
    input,
    nonce: '0x0',
    transactionIndex: '0x0',
    type: '0x2',
    maxFeePerGas: '0x77359400',
    maxPriorityFeePerGas: '0x1',
    chainId: '0x164AE',
    v: '0x0',
    r: '0x' + '00'.repeat(32),
    s: '0x' + '00'.repeat(32),
  };
}

function makeReceiptResponse() {
  return {
    transactionHash: MOCK_TX_HASH,
    blockHash: MOCK_BLOCK_HASH,
    blockNumber: '0x1' as Hex,
    from: MOCK_FROM.toLowerCase(),
    to: MOCK_TO.toLowerCase(),
    status: '0x1',
    gasUsed: '0x5208',
    cumulativeGasUsed: '0x5208',
    effectiveGasPrice: '0x3B9ACA00',
    contractAddress: null,
    logs: [],
    logsBloom: '0x' + '00'.repeat(256),
    transactionIndex: '0x0',
    type: '0x2',
  };
}

function makeBlockResponse() {
  return {
    hash: MOCK_BLOCK_HASH,
    number: '0x1' as Hex,
    timestamp: '0x60000000' as Hex,
    parentHash: '0x' + '00'.repeat(32),
    nonce: '0x0000000000000000',
    sha3Uncles: '0x' + '00'.repeat(32),
    logsBloom: '0x' + '00'.repeat(256),
    transactionsRoot: '0x' + '00'.repeat(32),
    stateRoot: '0x' + '00'.repeat(32),
    receiptsRoot: '0x' + '00'.repeat(32),
    miner: MOCK_FROM,
    difficulty: '0x0',
    totalDifficulty: '0x0',
    extraData: '0x',
    size: '0x100',
    gasLimit: '0x1C9C380',
    gasUsed: '0x5208',
    mixHash: '0x' + '00'.repeat(32),
    transactions: [MOCK_TX_HASH],
    uncles: [],
    baseFeePerGas: '0x3B9ACA00',
  };
}

// ── Test suites ────────────────────────────────────────────────────────────

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveABI', () => {

  // ── 1. Blockscout success path ───────────────────────────────────────
  describe('Blockscout success path', () => {
    it('returns Abi array when is_verified:true and abi present', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(
        mockResponse({ is_verified: true, abi: MOCK_BLOCKSCOUT_ABI, name: 'Token' }),
      ));

      const result = await resolveABI(MOCK_ADDRESS, { chain: giwaSepolia });
      expect(result).not.toBeNull();
      expect(Array.isArray(result)).toBe(true);
      expect(result!.length).toBe(MOCK_BLOCKSCOUT_ABI.length);
    });

    it('fetch called with URL containing smart-contracts/{address}', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        mockResponse({ is_verified: true, abi: MOCK_BLOCKSCOUT_ABI, name: 'Token' }),
      );
      vi.stubGlobal('fetch', fetchMock);

      await resolveABI(MOCK_ADDRESS, { chain: giwaSepolia });

      expect(fetchMock).toHaveBeenCalledOnce();
      const calledUrl = fetchMock.mock.calls[0][0] as string;
      expect(calledUrl).toMatch(/smart-contracts/);
      expect(calledUrl).toMatch(new RegExp(MOCK_ADDRESS, 'i'));
    });

    it('uses chain from options for Blockscout URL selection', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        mockResponse({ is_verified: true, abi: MOCK_BLOCKSCOUT_ABI, name: 'Token' }),
      );
      vi.stubGlobal('fetch', fetchMock);

      await resolveABI(MOCK_ADDRESS, { chain: giwaSepolia });

      const calledUrl = fetchMock.mock.calls[0][0] as string;
      expect(calledUrl).toMatch(/sepolia-explorer\.giwa\.io/);
    });
  });

  // ── 2. Blockscout no ABI (is_verified:false or abi:null) ─────────────
  describe('Blockscout no ABI — falls back to well-known then 4byte', () => {
    it('falls back to 4byte.directory for non-well-known selector', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 1,
          results: [{ text_signature: 'customFunction(uint256)', id: 1 }],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });
      expect(result).not.toBeNull();
      expect(Array.isArray(result)).toBe(true);
    });

    it('returns minimal [{ type:function, name, inputs, outputs:[] }] Abi from text_signature', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 1,
          results: [{ text_signature: 'customFunction(uint256)', id: 1 }],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      expect(result).not.toBeNull();
      expect(result!.length).toBe(1);
      const item = result![0] as { type: string; name: string; inputs: unknown[]; outputs: unknown[] };
      expect(item.type).toBe('function');
      expect(item.name).toBe('customFunction');
      expect(item.inputs).toHaveLength(1);
      expect(item.outputs).toHaveLength(0);
    });

    it('picks the oldest registration when 4byte returns squatted signatures', async () => {
      // 4byte accepts submissions from anyone and returns them newest-first.
      // Attackers register signatures that collide with well-known selectors, so
      // the newest entry is routinely a decoy. Live examples at the time of writing:
      //   0x2e1a7d4d → OwnerTransferV7b711143(uint256) before withdraw(uint256)
      //   0x40c10f19 → cat642998653(address,uint256)   before mint(address,uint256)
      // Re-deriving the selector cannot separate them: an entry only appears under
      // a selector because it hashes to it, so every candidate matches. Lowest id
      // is the entry catalogued first, before anyone had a reason to squat it.
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 2,
          results: [
            { text_signature: 'OwnerTransferV7b711143(uint256)', id: 1055560 },
            { text_signature: 'withdraw(uint256)', id: 1003 },
          ],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      expect(result).not.toBeNull();
      const item = result![0] as { name: string };
      expect(item.name).toBe('withdraw');
    });

    it('picks the oldest registration regardless of response order', async () => {
      // Guards against relying on the API's ordering rather than the id itself.
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 3,
          results: [
            { text_signature: 'mint(address,uint256)', id: 32353 },
            { text_signature: 'cat642998653(address,uint256)', id: 1056446 },
            { text_signature: 'decoy(address,uint256)', id: 999999 },
          ],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      const item = result![0] as { name: string };
      expect(item.name).toBe('mint');
    });

    it('walks pagination to find the oldest signature', async () => {
      // Results come newest-first, so with more registrations than fit on one page
      // the real signature sits on a later page. Taking only page 1 would return a
      // decoy. `ordering=id` is not honoured by the API, so pages must be walked.
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 4,
          next: 'http://www.4byte.directory/api/v1/signatures/?page=2',
          results: [
            { text_signature: 'decoyOne(uint256)', id: 900001 },
            { text_signature: 'decoyTwo(uint256)', id: 900000 },
          ],
        }))
        .mockResolvedValueOnce(mockResponse({
          count: 4,
          next: null,
          results: [
            { text_signature: 'decoyThree(uint256)', id: 500000 },
            { text_signature: 'withdraw(uint256)', id: 1003 },
          ],
        }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      const item = result![0] as { name: string };
      expect(item.name).toBe('withdraw');
      // Blockscout + 2 pages.
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('does not follow a pagination link pointing off 4byte', async () => {
      // `next` is third-party data; a tampered value must not redirect the walk.
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 2,
          next: 'https://evil.example.com/api/v1/signatures/?page=2',
          results: [{ text_signature: 'onlyOne(uint256)', id: 42 }],
        }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      const item = result![0] as { name: string };
      expect(item.name).toBe('onlyOne');
      // Blockscout + page 1 only — the off-site link was refused.
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('keeps the candidate found so far when a later page fails', async () => {
      // A timeout on page 2 must not discard what page 1 already produced —
      // otherwise a transient failure is worse than never paginating at all.
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 4,
          next: 'http://www.4byte.directory/api/v1/signatures/?page=2',
          results: [{ text_signature: 'firstPage(uint256)', id: 900000 }],
        }))
        .mockRejectedValueOnce(new Error('page 2 timeout'));
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      expect(result).not.toBeNull();
      const item = result![0] as { name: string };
      expect(item.name).toBe('firstPage');
    });

    it('keeps the candidate found so far when a later page returns non-OK', async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 4,
          next: 'http://www.4byte.directory/api/v1/signatures/?page=2',
          results: [{ text_signature: 'firstPage(uint256)', id: 900000 }],
        }))
        .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      const item = result![0] as { name: string };
      expect(item.name).toBe('firstPage');
    });

    it('keeps the candidate when a later page has a malformed body', async () => {
      // Shape errors and network errors are the same thing here: the page yielded
      // nothing usable, and neither may discard what page 1 already found. Each of
      // these once threw a TypeError out of the walk.
      const malformed: unknown[] = [
        null,                       // json() resolved to null
        { results: { a: 1 } },      // results is an object, not iterable
        { results: 42 },            // results is a number
        { results: [null] },        // an entry is null
        { results: [{ id: 'x', text_signature: 'a(uint256)' }] }, // id not a number
        { results: [{ id: 5 }] },   // text_signature missing
      ];

      for (const body of malformed) {
        const fetchMock = vi.fn()
          .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
          .mockResolvedValueOnce(mockResponse({
            count: 4,
            next: 'http://www.4byte.directory/api/v1/signatures/?page=2',
            results: [{ text_signature: 'firstPage(uint256)', id: 900000 }],
          }))
          .mockResolvedValueOnce({ ok: true, json: async () => body });
        vi.stubGlobal('fetch', fetchMock);

        const result = await resolveABI(MOCK_ADDRESS, {
          chain: giwaSepolia,
          calldataSelector: UNKNOWN_SELECTOR,
        });

        expect(result, `body: ${JSON.stringify(body)}`).not.toBeNull();
        const item = result![0] as { name: string };
        expect(item.name).toBe('firstPage');
      }
    });

    it('skips malformed entries but keeps well-formed ones on the same page', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 4,
          next: null,
          results: [
            null,
            { id: 'nope', text_signature: 'bad(uint256)' },
            { id: 1003, text_signature: 'withdraw(uint256)' },
            { id: 42 },
          ],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      // id 42 is lower but has no signature, so it is skipped rather than chosen.
      const item = result![0] as { name: string };
      expect(item.name).toBe('withdraw');
    });

    it('returns null when the only page is malformed', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce({ ok: true, json: async () => ({ results: 'not an array' }) }),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      expect(result).toBeNull();
    });

    it('returns null when the first 4byte page fails', async () => {
      // Nothing was found, so there is nothing to salvage.
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockRejectedValueOnce(new Error('page 1 timeout')),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      expect(result).toBeNull();
    });

    it('stops walking after the page cap', async () => {
      // A hostile endpoint could otherwise chain `next` forever.
      const page = (id: number) => mockResponse({
        count: 99,
        next: 'http://www.4byte.directory/api/v1/signatures/?page=n',
        results: [{ text_signature: `sig${id}(uint256)`, id }],
      });
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValue(page(500));
      vi.stubGlobal('fetch', fetchMock);

      await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      // Blockscout + at most 3 pages.
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it('returns null when 4byte reports no signatures', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({ count: 0, results: [] })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      expect(result).toBeNull();
    });
  });

  describe('calldataSelector validation', () => {
    it('ignores a selector that could inject query parameters', async () => {
      // resolveABI is a public export, so the Hex type is a compile-time hint only.
      // "0x12345678&page_size=1" would be parsed as a second query parameter and
      // change what the request asks for.
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: '0x12345678&page_size=1' as Hex,
      });

      expect(result).toBeNull();
      // Blockscout was tried; the 4byte request was not made.
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('ignores selectors of the wrong length or shape', async () => {
      for (const bad of ['0x1234', '0x123456789', 'a9059cbb', '0xZZZZZZZZ']) {
        const fetchMock = vi.fn()
          .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }));
        vi.stubGlobal('fetch', fetchMock);

        const result = await resolveABI(MOCK_ADDRESS, {
          chain: giwaSepolia,
          calldataSelector: bad as Hex,
        });

        expect(result).toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);
      }
    });

    it('ignores non-string selectors instead of coercing them', async () => {
      // `RegExp.prototype.test` runs ToString on its argument. That conversion throws for
      // a Symbol and re-throws from a hostile `toString()`, and this check sits outside
      // the Blockscout try — so without a typeof guard either one escapes `resolveABI`
      // and breaks its documented "never throws" contract.
      const throwing = {
        toString() {
          throw new Error('selector toString boom');
        },
      };

      for (const bad of [Symbol('0xa9059cbb'), throwing, 123, {}, null, true]) {
        const fetchMock = vi.fn()
          .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }));
        vi.stubGlobal('fetch', fetchMock);

        await expect(
          resolveABI(MOCK_ADDRESS, {
            chain: giwaSepolia,
            calldataSelector: bad as never,
          }),
        ).resolves.toBeNull();

        // Blockscout was tried; no selector-driven request followed.
        expect(fetchMock).toHaveBeenCalledTimes(1);
      }
    });

    it('does not let an array launder itself into a valid selector', async () => {
      // ToString turns ["0xa9059cbb"] into "0xa9059cbb", which passes SELECTOR_RE and
      // would resolve to the ERC-20 `transfer` ABI from the well-known registry.
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: ['0xa9059cbb'] as never,
      });

      expect(result).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('still resolves a well-formed selector', async () => {
      // Guards against the shape check rejecting valid input.
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 1,
          next: null,
          results: [{ text_signature: 'customFunction(uint256)', id: 1 }],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      const item = result![0] as { name: string };
      expect(item.name).toBe('customFunction');
    });
  });

  describe('address validation before URL interpolation', () => {
    it('returns null for a malformed address instead of building the request', async () => {
      // resolveABI is a public export, so an unchecked value can escape the API
      // path: `${explorerUrl}/smart-contracts/../../../../admin` normalises to
      // <host>/admin. The contract is "never throws", so this returns null.
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI('../../../../admin' as Address, {
        chain: giwaSepolia,
      });

      expect(result).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not follow a proxy hop whose address is malformed', async () => {
      // The implementation address comes out of the explorer response, which is
      // outside our trust boundary.
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockResponse({
          is_verified: false,
          abi: null,
          name: 'Proxy',
          implementations: [{ address_hash: '../../../admin', name: 'Impl' }],
        }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, { chain: giwaSepolia });

      expect(result).toBeNull();
      // Only the first lookup happened — the bad hop was not requested.
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  // ── 2b. Well-known ABI registry ──────────────────────────────────────
  describe('well-known ABI registry', () => {
    it('returns ERC-20 ABI for transfer selector when Blockscout fails (skips 4byte)', async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: TRANSFER_SELECTOR,
      });

      expect(result).not.toBeNull();
      // Should be the full ERC-20 ABI (not a minimal 4byte result)
      const names = result!.filter((i) => i.type === 'function').map((i) => ('name' in i ? i.name : ''));
      expect(names).toContain('transfer');
      expect(names).toContain('balanceOf');
      expect(names).toContain('decimals');
      // 4byte should NOT have been called (only 1 fetch for Blockscout)
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('falls through to 4byte for non-well-known selector', async () => {
      const unknownSelector = '0xdeadbeef' as Hex;
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 1,
          results: [{ text_signature: 'someFunction(uint256)', id: 1 }],
        }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: unknownSelector,
      });

      expect(result).not.toBeNull();
      const item = result![0] as { name: string };
      expect(item.name).toBe('someFunction');
      // Both Blockscout and 4byte were called
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  // ── 3. 4byte fallback edge cases ─────────────────────────────────────
  describe('4byte fallback', () => {
    const structuredSignatures = [
      {
        signature: 'execute((address,uint256,bytes)[])',
        input: {
          type: 'tuple[]',
          components: [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes' }],
        },
        args: [[[MOCK_FROM, 42n, '0x1234']]],
      },
      {
        signature: 'configure((address,(uint256,bool)))',
        input: {
          type: 'tuple',
          components: [
            { type: 'address' },
            { type: 'tuple', components: [{ type: 'uint256' }, { type: 'bool' }] },
          ],
        },
        args: [[MOCK_FROM, [42n, true]]],
      },
      {
        signature: 'batch((address,uint256)[2])',
        input: {
          type: 'tuple[2]',
          components: [{ type: 'address' }, { type: 'uint256' }],
        },
        args: [[[MOCK_FROM, 42n], [MOCK_TO, 84n]]],
      },
    ];

    it.each(structuredSignatures)('decodes calldata using the fallback for $signature', async ({ signature, input, args }) => {
      // Encode from a separately specified ABI, not the resolver's parser.
      const functionName = signature.slice(0, signature.indexOf('('));
      const expected: Abi = [{
        type: 'function', name: functionName,
        inputs: [{ ...input, name: 'arg0' }], outputs: [], stateMutability: 'nonpayable',
      }];
      const data = encodeFunctionData({ abi: expected, functionName, args });
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(mockResponse({
        results: [{ id: 1, text_signature: signature }],
      })));

      const resolved = await resolveABI(MOCK_ADDRESS, { calldataSelector: data.slice(0, 10) as Hex });

      expect(resolved).toEqual(expected);
      expect(decodeFunctionData({ abi: resolved!, data }).args).toEqual(args);
    });

    it.each(['invalid-no-parens', 'broken((address,uint256)', 'bad(uint257)', 'bad(notAnAbiType)'])('returns null for invalid signature %s', async (signature) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(mockResponse({
        results: [{ id: 1, text_signature: signature }],
      })));

      await expect(resolveABI(MOCK_ADDRESS, { calldataSelector: UNKNOWN_SELECTOR })).resolves.toBeNull();
    });

    it('returns null when 4byte returns count:0', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({ count: 0, results: [] })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });
      expect(result).toBeNull();
    });

    it('uses first result when 4byte returns multiple matches', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 2,
          results: [
            { text_signature: 'customFunc(address,uint256)', id: 1 },
            { text_signature: 'customFunc(address,uint256,bytes)', id: 2 },
          ],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });

      expect(result).not.toBeNull();
      const item = result![0] as { name: string; inputs: unknown[] };
      expect(item.name).toBe('customFunc');
      // First match: 2 inputs (address,uint256)
      expect(item.inputs).toHaveLength(2);
    });
  });

  // ── 3b. Proxy contract detection ────────────────────────────────────
  describe('proxy contract detection', () => {
    const IMPL_ADDRESS = '0xC0d3c0d3c0D3c0D3C0d3C0D3C0D3c0d3c0d30007' as Address;
    const PROXY_ABI: Abi = [
      { type: 'function', name: 'implementation', inputs: [], outputs: [{ name: '', type: 'address' }], stateMutability: 'view' },
    ];
    const IMPL_ABI: Abi = [
      { type: 'function', name: 'sendMessage', inputs: [{ name: 'target', type: 'address' }, { name: 'message', type: 'bytes' }, { name: 'minGasLimit', type: 'uint32' }], outputs: [], stateMutability: 'payable' },
    ];

    it('returns implementation ABI when Blockscout response has implementations[]', async () => {
      vi.stubGlobal('fetch', vi.fn()
        // 1st call: proxy contract response
        .mockResolvedValueOnce(mockResponse({
          is_verified: true,
          abi: PROXY_ABI,
          name: 'Proxy',
          implementations: [{ address_hash: IMPL_ADDRESS, name: 'L2CrossDomainMessenger' }],
        }))
        // 2nd call: implementation contract response
        .mockResolvedValueOnce(mockResponse({
          is_verified: true,
          abi: IMPL_ABI,
          name: 'L2CrossDomainMessenger',
          implementations: [],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, { chain: giwaSepolia });
      expect(result).not.toBeNull();
      expect(result!.length).toBe(IMPL_ABI.length);
      const item = result![0] as { name: string };
      expect(item.name).toBe('sendMessage');
    });

    it('falls back to proxy ABI when implementation fetch fails', async () => {
      vi.stubGlobal('fetch', vi.fn()
        // 1st call: proxy contract response
        .mockResolvedValueOnce(mockResponse({
          is_verified: true,
          abi: PROXY_ABI,
          name: 'Proxy',
          implementations: [{ address_hash: IMPL_ADDRESS, name: 'L2CrossDomainMessenger' }],
        }))
        // 2nd call: implementation fetch throws (network error)
        .mockRejectedValueOnce(new Error('Network error')),
      );

      const result = await resolveABI(MOCK_ADDRESS, { chain: giwaSepolia });
      expect(result).not.toBeNull();
      const item = result![0] as { name: string };
      // Falls back to proxy's own ABI
      expect(item.name).toBe('implementation');
    });

    it('follows proxy chain up to 2 hops deep', async () => {
      const IMPL2_ADDRESS = '0xDeadDeAddeAddEAddeadDEaDDEAdDeaDDeAD0007' as Address;
      const IMPL2_ABI: Abi = [
        { type: 'function', name: 'deepFunction', inputs: [], outputs: [], stateMutability: 'view' },
      ];

      vi.stubGlobal('fetch', vi.fn()
        // hop 0: proxy → points to IMPL_ADDRESS
        .mockResolvedValueOnce(mockResponse({
          is_verified: true, abi: PROXY_ABI, name: 'Proxy',
          implementations: [{ address_hash: IMPL_ADDRESS, name: 'Impl1' }],
        }))
        // hop 1: IMPL_ADDRESS → also a proxy, points to IMPL2_ADDRESS
        .mockResolvedValueOnce(mockResponse({
          is_verified: true, abi: IMPL_ABI, name: 'Impl1',
          implementations: [{ address_hash: IMPL2_ADDRESS, name: 'Impl2' }],
        }))
        // hop 2: IMPL2_ADDRESS → final implementation (depth=2, no more recursion)
        .mockResolvedValueOnce(mockResponse({
          is_verified: true, abi: IMPL2_ABI, name: 'Impl2',
          implementations: [],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, { chain: giwaSepolia });
      // At depth=1 (IMPL_ADDRESS), implementations present but depth=1 < 2 → recurses into IMPL2
      // At depth=2 (IMPL2_ADDRESS), depth=2 is not < 2 → stops; returns IMPL2's own ABI
      expect(result).not.toBeNull();
      const item = result![0] as { name: string };
      expect(item.name).toBe('deepFunction');
    });

    it('does not recurse beyond depth 2', async () => {
      const CHAIN_ADDR = '0x1111111111111111111111111111111111111111' as Address;
      const fetchMock = vi.fn()
        // depth 0: proxy
        .mockResolvedValueOnce(mockResponse({
          is_verified: false, abi: null, name: 'Proxy0',
          implementations: [{ address_hash: IMPL_ADDRESS, name: 'Proxy1' }],
        }))
        // depth 1: also a proxy
        .mockResolvedValueOnce(mockResponse({
          is_verified: false, abi: null, name: 'Proxy1',
          implementations: [{ address_hash: CHAIN_ADDR, name: 'Proxy2' }],
        }))
        // depth 2: CHAIN_ADDR — has implementations but depth limit reached, no more recursion
        .mockResolvedValueOnce(mockResponse({
          is_verified: true, abi: IMPL_ABI, name: 'Impl',
          implementations: [{ address_hash: MOCK_ADDRESS, name: 'ShouldNeverBeReached' }],
        }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, { chain: giwaSepolia });
      // depth 2 stops recursion, returns its own ABI
      expect(result).not.toBeNull();
      const item = result![0] as { name: string };
      expect(item.name).toBe('sendMessage');
      // Total fetch calls: depth0(proxy) + depth1(impl) + depth2(impl2) = 3; no 4th call
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });

  // ── 4. Error handling ─────────────────────────────────────────────────
  describe('error handling', () => {
    it('returns null (no throw) when Blockscout fetch throws network error', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('Network error')));

      const result = await resolveABI(MOCK_ADDRESS, { chain: giwaSepolia });
      expect(result).toBeNull();
    });

    it('returns null (no throw) when 4byte fetch throws network error', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockRejectedValueOnce(new Error('Network error')),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });
      expect(result).toBeNull();
    });

    it('returns null when address has no known explorer for chain (unknown chain)', async () => {
      // Use a chain that has no explorer configured — no fetch should be called
      const unknownChain = { id: 99999, name: 'Unknown', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['http://localhost:8545'] } } };
      vi.stubGlobal('fetch', vi.fn());

      const result = await resolveABI(MOCK_ADDRESS, { chain: unknownChain as never });
      // No Blockscout URL for this chain, and no calldataSelector → null
      expect(result).toBeNull();
    });

    it('returns null when address is null', async () => {
      const result = await resolveABI(null, { chain: giwaSepolia });
      expect(result).toBeNull();
    });

    it('skips Blockscout and uses 4byte when no chain provided (non-well-known selector)', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(mockResponse({
        count: 1,
        results: [{ text_signature: 'customFunction(uint256)', id: 1 }],
      }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await resolveABI(MOCK_ADDRESS, { calldataSelector: UNKNOWN_SELECTOR });

      expect(result).not.toBeNull();
      const item = result![0] as { name: string };
      expect(item.name).toBe('customFunction');
      // Only one fetch call (4byte only, no Blockscout)
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const calledUrl = fetchMock.mock.calls[0][0] as string;
      expect(calledUrl).toMatch(/4byte\.directory/);
    });

    it('returns null when Blockscout response is not ok (non-2xx) and selector is non-well-known', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(mockResponse({}, false)));

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });
      // Blockscout: not ok; 4byte: no second mock call set up → treated as no calldataSelector path
      // Actually fetch is mocked only once (Blockscout), so 4byte would throw → returns null
      expect(result).toBeNull();
    });

    it('returns null when 4byte response is not ok', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({}, false)), // 4byte returns non-ok
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });
      expect(result).toBeNull();
    });

    it('returns null when 4byte returns malformed text_signature (parseTextSignatureToAbi returns null)', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 1,
          results: [{ text_signature: 'invalid-no-parens', id: 1 }],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: UNKNOWN_SELECTOR,
      });
      expect(result).toBeNull();
    });

    it('parses function with no arguments (empty inputs branch)', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
        .mockResolvedValueOnce(mockResponse({
          count: 1,
          results: [{ text_signature: 'noArgs()', id: 1 }],
        })),
      );

      const result = await resolveABI(MOCK_ADDRESS, {
        chain: giwaSepolia,
        calldataSelector: '0x12345678' as Hex,
      });

      expect(result).not.toBeNull();
      const item = result![0] as { name: string; inputs: unknown[] };
      expect(item.name).toBe('noArgs');
      expect(item.inputs).toHaveLength(0);
    });
  });
});

// ── 5. autoResolve in getTransaction ───────────────────────────────────────

describe('getTransaction autoResolve', () => {
  it('recovers a tuple-based swap call through the 4byte fallback', async () => {
    // Uniswap V3 SwapRouter's canonical exactInputSingle tuple signature.
    const signature = 'exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))';
    const swapAbi = [{
      type: 'function', name: 'exactInputSingle', stateMutability: 'payable',
      inputs: [{ type: 'tuple', components: [
        { type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'address' },
        { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint160' },
      ] }], outputs: [{ type: 'uint256' }],
    }] as const;
    const args = [[MOCK_FROM, MOCK_TO, 3000, MOCK_FROM, 1700000000n, 1000000n, 900000n, 0n]] as const;
    const calldata = encodeFunctionData({ abi: swapAbi, functionName: 'exactInputSingle', args });
    expect(calldata.slice(0, 10)).toBe('0x414bf389');
    const client = createMockGIWAClient({
      eth_getTransactionByHash: () => makeTxResponse(calldata),
      eth_getTransactionReceipt: () => makeReceiptResponse(),
      eth_getBlockByHash: () => makeBlockResponse(),
    });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
      .mockResolvedValueOnce(mockResponse({ results: [{ id: 1, text_signature: signature }] })),
    );

    const result = await getTransaction(client, { hash: MOCK_TX_HASH, autoResolve: true });

    expect(result.decodedCall).toMatchObject({ functionName: 'exactInputSingle', args, selector: '0x414bf389' });
    expect(result.status).toBe('success');
    expect(result.inclusion).toBe('sealed');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('calls resolveABI when autoResolve:true and no abi param provided', async () => {
    const calldata = (TRANSFER_SELECTOR + '00'.repeat(64)) as Hex;
    const client = createMockGIWAClient({
      eth_getTransactionByHash: () => makeTxResponse(calldata),
      eth_getTransactionReceipt: () => makeReceiptResponse(),
      eth_getBlockByHash: () => makeBlockResponse(),
    });

    // Blockscout returns verified ABI
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(
      mockResponse({ is_verified: true, abi: MOCK_BLOCKSCOUT_ABI, name: 'Token' }),
    ));

    const result = await getTransaction(client, { hash: MOCK_TX_HASH, autoResolve: true });
    expect(result).toBeDefined();
    // fetch was called (resolveABI was invoked)
    expect(vi.mocked(fetch)).toHaveBeenCalled();
  });

  it('decodedCall populated when resolveABI returns matching ABI', async () => {
    // Use actual transfer(address,uint256) encoded calldata so it decodes properly
    const { encodeFunctionData } = await import('viem');
    const calldata = encodeFunctionData({
      abi: MOCK_BLOCKSCOUT_ABI,
      functionName: 'transfer',
      args: [MOCK_FROM, 1000000n],
    });

    const client = createMockGIWAClient({
      eth_getTransactionByHash: () => makeTxResponse(calldata),
      eth_getTransactionReceipt: () => makeReceiptResponse(),
      eth_getBlockByHash: () => makeBlockResponse(),
    });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(
      mockResponse({ is_verified: true, abi: MOCK_BLOCKSCOUT_ABI, name: 'Token' }),
    ));

    const result = await getTransaction(client, { hash: MOCK_TX_HASH, autoResolve: true });
    expect(result.decodedCall).not.toBeNull();
    expect(result.decodedCall!.functionName).toBe('transfer');
  });

  it('decodedCall stays null when resolveABI returns null', async () => {
    const calldata = (UNKNOWN_SELECTOR + '00'.repeat(64)) as Hex;
    const client = createMockGIWAClient({
      eth_getTransactionByHash: () => makeTxResponse(calldata),
      eth_getTransactionReceipt: () => makeReceiptResponse(),
      eth_getBlockByHash: () => makeBlockResponse(),
    });

    // Blockscout: not verified; 4byte: no results
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(mockResponse({ is_verified: false, abi: null, name: '' }))
      .mockResolvedValueOnce(mockResponse({ count: 0, results: [] })),
    );

    const result = await getTransaction(client, { hash: MOCK_TX_HASH, autoResolve: true });
    expect(result.decodedCall).toBeNull();
  });
});
