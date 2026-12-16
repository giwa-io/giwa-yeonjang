import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BaseError, HttpRequestError, MethodNotSupportedRpcError, RpcRequestError, SocketClosedError, TimeoutError, UnknownRpcError, WebSocketRequestError, concatHex, custom, fallback, http, keccak256, numberToHex, pad, size, toRlp } from 'viem';
import type { Transport } from 'viem';

import { giwaSepolia } from 'viem/chains';
import { formatUserOperation, getUserOperationHash } from 'viem/account-abstraction';

import { GIWAErrorCode, createGIWAClient, createLocalAccount } from '@giwa-io/core';
import { checkSubmissionAnswer, guardWalletSubmissions, signedTransactionHash, submissionAnswerLost, submit } from '../../src/actions/submission';
import { transferEth } from '../../src/actions/transfer/transfer-eth';
import { createMockBrowserGIWAClient, createMockGIWAClient, createMockSmartGIWAClient } from '../helpers/mock-transport';

const URL = 'http://127.0.0.1:8545';
const send = (method: string) => ({ method, params: ['0x02f8'] });

/** Wrapped the way viem wraps a failed send: an outer error with the request error as cause. */
function wrapped(cause: Error) {
  return new BaseError('Execution failed.', { cause });
}

/** What a test row submitted, from the request body viem recorded (a UserOperation for eth_sendUserOperation). */
const kindOf = (error: unknown) => {
  const { body, metaMessages } = error as { body?: unknown; metaMessages?: string[] };
  const recorded = body ?? metaMessages?.find((m) => m.startsWith('Request body: '))?.slice('Request body: '.length);
  return /"method":"eth_sendUserOperation"/.test(typeof recorded === 'string' ? recorded : JSON.stringify(recorded ?? null))
    ? 'UserOperation' as const
    : 'transaction' as const;
};

describe('submissionAnswerLost', () => {
  it.each([
    ['a timed-out eth_sendRawTransaction', new TimeoutError({ body: send('eth_sendRawTransaction'), url: URL })],
    ['a timed-out eth_sendUserOperation', new TimeoutError({ body: send('eth_sendUserOperation'), url: URL })],
    ['a dropped connection on submission (no status)', new HttpRequestError({ body: send('eth_sendRawTransaction'), url: URL })],
    ['a 502 from a gateway on submission', new HttpRequestError({ body: send('eth_sendTransaction'), status: 502, url: URL })],
    ['the same, wrapped by viem', wrapped(new TimeoutError({ body: send('eth_sendRawTransaction'), url: URL }))],
    ['a timed-out wallet_sendTransaction (viem fallback for JSON-RPC accounts)', new TimeoutError({ body: send('wallet_sendTransaction'), url: URL })],
    ['a 504 that carries a JSON-RPC error body', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32603, message: 'upstream timeout' }, status: 504, url: URL })],
    ['"already known" from the node', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32000, message: 'already known' }, url: URL })],
    ['an old Geth "known transaction: <hash>"', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32000, message: 'known transaction: 0x' + 'ab'.repeat(32) }, url: URL })],
    ['a 503 with a -325xx code on an EOA submission (the code means nothing outside eth_sendUserOperation)', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32500, message: 'service unavailable' }, status: 503, url: URL })],
    ['a 503 with a -325xx code on an EOA submission whose error text names eth_sendUserOperation', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32500, message: 'proxy error {"method":"eth_sendUserOperation"}' }, status: 503, url: URL })],
    ['"already known" with a -325xx code on an EOA submission', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32500, message: 'already known' }, url: URL })],
    ['"Transaction with the same hash was already imported." from a custom RPC', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32010, message: 'Transaction with the same hash was already imported.' }, url: URL })],
  ])('is true for %s — it may have been accepted', (_label, error) => {
    expect(submissionAnswerLost(error, kindOf(error))).toBe(true);
  });

  it.each([
    ['a JSON-RPC rejection (the server answered)', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32000, message: 'nonce too low' }, url: URL })],
    ['a 429 on submission (refused before processing)', new HttpRequestError({ body: send('eth_sendRawTransaction'), status: 429, url: URL })],
    ['a timeout before submission (gas estimation)', new TimeoutError({ body: { method: 'eth_estimateGas', params: [] }, url: URL })],
    ['a dropped connection before submission', new HttpRequestError({ body: { method: 'eth_getTransactionCount', params: [] }, url: URL })],
    ['"unknown transaction" (contains "known transaction", but is a rejection)', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32000, message: 'unknown transaction' }, url: URL })],
    ['a vague "already exists"', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32000, message: 'account already exists' }, url: URL })],
    ['another transaction with the same nonce already imported', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32010, message: 'A different transaction with the same nonce was already imported.' }, url: URL })],
    ['a bundler validation rejection whose reason is "transaction already imported"', new RpcRequestError({ body: send('eth_sendUserOperation'), error: { code: -32500, message: 'AA23 reverted: transaction already imported' }, url: URL })],
    ['a bundler rejection (-32500) sent with an HTTP 500', new RpcRequestError({ body: send('eth_sendUserOperation'), error: { code: -32500, message: 'AA21 didn\'t pay prefund' }, status: 500, url: URL })],
    ['a node message that only quotes an accepted phrase', new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32000, message: 'execution reverted: transaction already imported' }, url: URL })],
    ['a bundler validation rejection whose reason says "already imported"', new RpcRequestError({ body: send('eth_sendUserOperation'), error: { code: -32500, message: 'AA23 reverted: session key already imported' }, url: URL })],
    ['a timeout of another request whose error text names a submission method', new TimeoutError({ body: { method: 'eth_estimateGas', params: [] }, url: 'http://rpc/"method":"eth_sendRawTransaction"' })],
    ['a rejection of another request whose error text names a submission method', new RpcRequestError({ body: { method: 'eth_getTransactionCount', params: [] }, error: { code: -32000, message: 'already known {"method":"eth_sendRawTransaction"}' }, status: 503, url: URL })],
    ['a request body viem could not record', Object.assign(new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32000, message: 'already known' }, url: URL }), { metaMessages: ['Request body: {not json'] })],
    ['an unrelated error', new Error('boom')],
  ])('is false for %s', (_label, error) => {
    expect(submissionAnswerLost(error, kindOf(error))).toBe(false);
  });

  // A gateway answering a whole batch (one EOA submission, one UserOperation)
  // with a 503 and a bundler code: viem gives that error to both calls.
  const mixedBatch = () => new RpcRequestError({
    body: [send('eth_sendRawTransaction'), send('eth_sendUserOperation')],
    error: { code: -32500, message: 'upstream unavailable' },
    status: 503,
    url: URL,
  });

  it("keeps a transaction's lost answer unknown when its batch also carried a UserOperation", () => {
    expect(submissionAnswerLost(mixedBatch(), 'transaction')).toBe(true);
  });

  it("does not read a gateway's 5xx to a whole batch as the bundler's rejection of the UserOperation", () => {
    expect(submissionAnswerLost(mixedBatch(), 'UserOperation')).toBe(true);
  });

  it("keeps a 5xx to a one-request batch unknown: viem drops the reply's id, so it cannot be pinned to the request", () => {
    const error = new RpcRequestError({ body: [send('eth_sendUserOperation')], error: { code: -32500, message: 'AA21 didn\'t pay prefund' }, status: 500, url: URL });
    expect(submissionAnswerLost(error, 'UserOperation')).toBe(true);
  });

  it('keeps a 5xx to a batch of a gas estimate and another call\'s submission unknown — it cannot be pinned to either call', () => {
    // viem hands the same error to both calls. Reading it as the estimate's
    // failure could be wrong for the submission, and resending that could run it twice.
    const error = new RpcRequestError({
      body: [send('eth_estimateUserOperationGas'), send('eth_sendUserOperation')],
      error: { code: -32500, message: 'upstream unavailable' },
      status: 503,
      url: URL,
    });
    expect(submissionAnswerLost(error, 'UserOperation')).toBe(true);
  });

  it('applies the bundler codes only when a UserOperation was submitted', () => {
    const error = new RpcRequestError({ body: send('eth_sendUserOperation'), error: { code: -32500, message: 'rejected' }, status: 503, url: URL });
    expect(submissionAnswerLost(error, 'UserOperation')).toBe(false);
    expect(submissionAnswerLost(error, 'transaction')).toBe(true);
  });
});

describe('over a real HTTP transport', () => {
  // A local JSON-RPC node that answers every pre-send call normally and the
  // submission however the test says.
  let server: Server;
  let rpcUrl: string;
  let onSend: (res: ServerResponse, id: unknown) => void;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const { id, method } = JSON.parse(body);
        if (method === 'eth_sendRawTransaction') return onSend(res, id);
        const result = ({
          eth_chainId: '0x164ae',
          eth_getTransactionCount: '0x0',
          eth_maxPriorityFeePerGas: '0x1',
          eth_estimateGas: '0x5208',
          eth_gasPrice: '0x1',
          eth_getBlockByNumber: { baseFeePerGas: '0x1', number: '0x1', hash: '0x' + 'cc'.repeat(32), timestamp: '0x1', gasLimit: '0x1C9C380', gasUsed: '0x0' },
        } as Record<string, unknown>)[method] ?? null;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      });
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    rpcUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });

  // Over a real viem http({ batch: true }) transport: what decides is whether
  // viem could attribute the bundler's reply to the request.
  async function batchedSubmit(status: number, replyId: (id: number) => unknown) {
    const bundler = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const requests = JSON.parse(body) as Array<{ id: number }>;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(requests.map(({ id }) => ({ jsonrpc: '2.0', id: replyId(id), error: { code: -32500, message: "AA21 didn't pay prefund" } }))));
      });
    });
    await new Promise<void>((ready) => bundler.listen(0, '127.0.0.1', ready));
    try {
      const transport = http(`http://127.0.0.1:${(bundler.address() as AddressInfo).port}`, { batch: true, retryCount: 0 })({});
      return await transport.request({ method: 'eth_sendUserOperation', params: [{}, '0x' + '00'.repeat(20)] }).catch((e: unknown) => e);
    } finally {
      bundler.closeAllConnections();
      await new Promise((done) => bundler.close(done));
    }
  }

  it("keeps a bundler's -325xx in a batch reply matched to the request (HTTP 200) a rejection", async () => {
    const error = await batchedSubmit(200, (id) => id);
    expect(error).toBeInstanceOf(BaseError);
    expect(submissionAnswerLost(error, 'UserOperation')).toBe(false);
  });

  it.each([
    ['its own id', (id: number) => id],
    ['id null', () => null],
    ['another id', (id: number) => id + 1000],
  ])('keeps a 5xx with -325xx to a batched submission unknown, whatever the reply id (%s)', async (_, replyId) => {
    const error = await batchedSubmit(500, replyId);
    expect(error).toBeInstanceOf(BaseError);
    expect(submissionAnswerLost(error, 'UserOperation')).toBe(true);
  });

  const client = () => createGIWAClient({
    account: createLocalAccount({ privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' }),
    rpcUrl,
  });
  const TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

  it('a gateway 504 with a JSON-RPC body is TX_NOT_CONFIRMED, not TRANSFER_FAILED', async () => {
    onSend = (res, id) => {
      res.statusCode = 504;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: 'upstream request timeout' } }));
    };
    await expect(transferEth(client(), { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it('"already known" is TX_NOT_CONFIRMED: the node has the transaction', async () => {
    onSend = (res, id) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'already known' } }));
    };
    await expect(transferEth(client(), { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it('"Transaction with the same hash was already imported." is TX_NOT_CONFIRMED too', async () => {
    onSend = (res, id) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32010, message: 'Transaction with the same hash was already imported.' } }));
    };
    await expect(transferEth(client(), { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it('"A different transaction with the same nonce was already imported." stays TRANSFER_FAILED', async () => {
    onSend = (res, id) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32010, message: 'A different transaction with the same nonce was already imported.' } }));
    };
    await expect(transferEth(client(), { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TRANSFER_FAILED });
  });

  it('an explicit rejection stays TRANSFER_FAILED', async () => {
    onSend = (res, id) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'insufficient funds for gas * price + value' } }));
    };
    await expect(transferEth(client(), { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TRANSFER_FAILED });
  });
});

describe('a lost submission answer, end to end', () => {
  const TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

  it('is TX_NOT_CONFIRMED for an EOA transfer, not TRANSFER_FAILED', async () => {
    // The node may have taken the transaction; a retry on "failed" would send it twice.
    const client = createMockGIWAClient({
      eth_getTransactionCount: () => '0x0',
      eth_chainId: () => '0x164AE',
      eth_maxPriorityFeePerGas: () => '0x1',
      eth_estimateGas: () => '0x5208',
      eth_getBlockByNumber: () => ({ baseFeePerGas: '0x1', number: '0x1', hash: '0x' + 'cc'.repeat(32), timestamp: '0x1', gasLimit: '0x1C9C380', gasUsed: '0x0' }),
      eth_sendRawTransaction: () => { throw new TimeoutError({ body: send('eth_sendRawTransaction'), url: URL }); },
    });
    const error = await transferEth(client, { to: TO, amount: 1n }).catch((e) => e);
    expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
    expect(error.message).toContain('Do not call this again yet');
  });

  it("is TX_NOT_CONFIRMED when the wallet fallback (wallet_sendTransaction) gets no answer", async () => {
    // A JSON-RPC account whose wallet does not support eth_sendTransaction: viem
    // retries with wallet_sendTransaction, and that answer is lost.
    const client = createMockBrowserGIWAClient({
      eth_sendTransaction: () => { throw new MethodNotSupportedRpcError(new Error('eth_sendTransaction is not supported')); },
      wallet_sendTransaction: () => { throw new TimeoutError({ body: send('wallet_sendTransaction'), url: URL }); },
    });
    await expect(transferEth(client, { to: TO, amount: 1n })).rejects.toMatchObject({
      code: GIWAErrorCode.TX_NOT_CONFIRMED,
    });
  });

  // A browser wallet (JSON-RPC account over an EIP-1193 transport): its errors
  // carry no request body, only what the provider said.
  it.each([
    ['dropped the connection with no code of its own', () => new Error('connection closed')],
    ['reported a disconnect (4900)', () => Object.assign(new Error('Disconnected'), { code: 4900 })],
    ['reported the chain disconnected (4901)', () => Object.assign(new Error('Chain disconnected'), { code: 4901 })],
    ['timed out waiting (DOMException TimeoutError, legacy code 23)', () => new DOMException('The operation timed out.', 'TimeoutError')],
    ['lost the network while waiting (DOMException NetworkError, legacy code 19)', () => new DOMException('A network error occurred.', 'NetworkError')],
    ['had the wait for its answer aborted (AbortError)', () => new DOMException('This operation was aborted', 'AbortError')],
    ['dropped the connection, wrapping a DOMException that is not a refusal', () => new Error('send failed', { cause: new DOMException('A network error occurred.', 'NetworkError') })],
  ])('is TX_NOT_CONFIRMED when the wallet %s on eth_sendTransaction', async (_, failure) => {
    const client = createMockBrowserGIWAClient({ eth_sendTransaction: () => { throw failure(); } });
    await expect(transferEth(client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it.each([
    ['the user rejected it (4001)', () => Object.assign(new Error('User rejected the request.'), { code: 4001 })],
    ['the user rejected it (4001), over a network error further down', () => Object.assign(new Error('User rejected the request.'), { code: 4001, cause: new DOMException('A network error occurred.', 'NetworkError') })],
    ['the node refused it with its own code', () => Object.assign(new Error('insufficient funds for gas * price + value'), { code: -32000 })],
    ['the provider failed with an unrecognized code of its own', () => Object.assign(new Error('rejected by policy'), { code: -32099 })],
  ])('stays TRANSFER_FAILED when %s', async (_, failure) => {
    // viem retries a refused eth_sendTransaction as wallet_sendTransaction; a
    // wallet without that method says so (-32601), and viem rethrows the refusal.
    const client = createMockBrowserGIWAClient({
      eth_sendTransaction: () => { throw failure(); },
      wallet_sendTransaction: () => { throw Object.assign(new Error('Method not found'), { code: -32601 }); },
    });
    await expect(transferEth(client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TRANSFER_FAILED });
  });

  // Through createGIWAClient, as an app wires a browser wallet: a json-rpc
  // account over custom(provider) — the wallet transport the SDK guards.
  function browserWallet(answers: Record<string, (params: unknown) => unknown>) {
    const calls: string[] = [];
    const provider = {
      request: async ({ method, params }: { method: string; params?: unknown }) => {
        calls.push(method);
        const answer = answers[method] ?? ({ eth_chainId: () => '0x' + giwaSepolia.id.toString(16) } as Record<string, (p: unknown) => unknown>)[method];
        if (!answer) throw Object.assign(new Error(`The method ${method} does not exist`), { code: -32601 });
        return answer(params);
      },
    };
    const { address } = createLocalAccount({ privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' });
    const client = createGIWAClient({ account: { address, type: 'json-rpc' } as never, transport: custom(provider) });
    return { client, calls };
  }
  const alreadyKnown = () => { throw Object.assign(new Error('already known'), { code: -32000 }); };

  it("stops at the wallet's 'already known' to eth_sendTransaction: TX_NOT_CONFIRMED, no wallet_sendTransaction retry", async () => {
    const wallet = browserWallet({ eth_sendTransaction: alreadyKnown, wallet_sendTransaction: () => '0x' + 'ab'.repeat(32) });
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    expect(wallet.calls).not.toContain('wallet_sendTransaction');
  });

  it("reads the wallet's 'already known' to the wallet_sendTransaction retry as TX_NOT_CONFIRMED", async () => {
    const wallet = browserWallet({
      eth_sendTransaction: () => { throw Object.assign(new Error('invalid params'), { code: -32602 }); },
      wallet_sendTransaction: alreadyKnown,
    });
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    expect(wallet.calls).toContain('wallet_sendTransaction');
  });

  it("reads an 'already known' the wallet nests in data.originalError (MetaMask) as TX_NOT_CONFIRMED", async () => {
    const wallet = browserWallet({
      eth_sendTransaction: () => {
        throw Object.assign(new Error('Internal JSON-RPC error.'), { code: -32603, data: { originalError: { code: -32000, message: 'already known' } } });
      },
    });
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    expect(wallet.calls.filter((m) => m.endsWith('_sendTransaction'))).toEqual(['eth_sendTransaction']);
  });

  it.each([
    ['timed out (DOMException TimeoutError)', () => new DOMException('The operation timed out.', 'TimeoutError')],
    ['disconnected (4900)', () => Object.assign(new Error('Disconnected'), { code: 4900 })],
  ])("treats a chain-id check that %s like a lost submission — viem's errors cannot say it came before one", async (_, failure) => {
    const wallet = browserWallet({ eth_chainId: () => { throw failure(); }, eth_sendTransaction: () => '0x' + 'ab'.repeat(32) });
    // …and says when a resend is safe: only once the wallet says the request ended unsent — a request
    // not yet prompted can still be waiting in the wallet.
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({
      code: GIWAErrorCode.TX_NOT_CONFIRMED,
      message: expect.stringMatching(/Send again only if the wallet itself says this request ended before it was sent.*can still be waiting in the wallet/),
    });
    expect(wallet.calls).not.toContain('eth_sendTransaction');
  });

  it('refuses a fallback transport for a json-rpc account: a submission must reach its wallet only', () => {
    const provider = { request: async () => '0x1' };
    const { address } = createLocalAccount({ privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' });
    expect(() => createGIWAClient({
      account: { address, type: 'json-rpc' } as never,
      transport: fallback([custom(provider), http('http://127.0.0.1:8545')]),
    })).toThrow(expect.objectContaining({ code: GIWAErrorCode.CLIENT_MISSING_TRANSPORT }));
  });

  it('refuses a transport that is a fallback only for the wallet client (built with the account)', () => {
    const provider = { request: async () => '0x1' };
    const { address } = createLocalAccount({ privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' });
    const readsPlainWritesFallback: Transport = (config) => ((config as { account?: unknown }).account
      ? fallback([custom(provider), http('http://127.0.0.1:8545')])(config)
      : custom(provider)(config));
    expect(() => createGIWAClient({ account: { address, type: 'json-rpc' } as never, transport: readsPlainWritesFallback }))
      .toThrow(expect.objectContaining({ code: GIWAErrorCode.CLIENT_MISSING_TRANSPORT }));
  });

  it("passes the wallet's own error object through unchanged (no copies)", async () => {
    const shared = new DOMException('This operation was aborted', 'AbortError');
    const transport = guardWalletSubmissions(custom({ request: async () => { throw shared; } }))({ chain: giwaSepolia, retryCount: 0 });
    await transport.request({ method: 'eth_chainId' }).catch(() => undefined);
    await expect(transport.request({ method: 'eth_chainId' })).rejects.toBe(shared);
  });


  // A DOMException from another realm (an iframe): `instanceof DOMException` is
  // false, and its getters throw unless called on the real object.
  function foreignAbortError() {
    const foreign = new DOMException('This operation was aborted', 'AbortError');
    const realm = Object.create(Error.prototype, {
      name: { get(this: unknown) { if (this !== foreign) throw new TypeError('Illegal invocation'); return 'AbortError'; } },
      message: { get(this: unknown) { if (this !== foreign) throw new TypeError('Illegal invocation'); return 'This operation was aborted'; } },
      code: { get(this: unknown) { if (this !== foreign) throw new TypeError('Illegal invocation'); return 20; } },
      [Symbol.toStringTag]: { value: 'DOMException' },
    });
    Object.setPrototypeOf(foreign, realm);
    return foreign;
  }

  it('keeps both submissions unconfirmed when the wallet reuses a DOMException from another realm', async () => {
    const shared = foreignAbortError();
    expect(shared instanceof DOMException).toBe(false);
    const wallet = browserWallet({ eth_sendTransaction: () => { throw shared; } });
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it('keeps a submission unconfirmed when it reuses the error of an earlier chain-id check whose code getter reads a private field', async () => {
    class WalletAbortError extends Error {
      readonly #code = 20;
      get code() { return this.#code; }
      constructor() { super('This operation was aborted'); this.name = 'AbortError'; }
    }
    const shared = new WalletAbortError();
    let chainIdCalls = 0;
    const wallet = browserWallet({
      eth_chainId: () => { if (++chainIdCalls === 1) throw shared; return '0x' + giwaSepolia.id.toString(16); },
      eth_sendTransaction: () => { throw shared; },
    });
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it("keeps both submissions unconfirmed when a wallet adapter reuses one UnknownRpcError (viem's -1, not the wallet's code)", async () => {
    const shared = new UnknownRpcError(new Error('connection closed'));
    const wallet = browserWallet({ eth_sendTransaction: () => { throw shared; } });
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });


  it("keeps an unguarded client's lost submission unconfirmed, even with an error object a guarded client saw before", async () => {
    // The same UnknownRpcError comes back first through the SDK's wallet, then
    // through a WalletClient wired without the guard: nothing about the first
    // call may decide the second.
    const shared = new UnknownRpcError(new Error('connection closed'));
    const guarded = browserWallet({ eth_chainId: () => { throw shared; } });
    await expect(transferEth(guarded.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    const unguarded = createMockBrowserGIWAClient({ eth_sendTransaction: () => { throw shared; } });
    await expect(transferEth(unguarded, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it("keeps a submission unconfirmed when the app delegates sendTransaction to another wallet past the SDK's guard", async () => {
    // walletClient.extend() sends through a second, unguarded wallet: the guard's
    // count does not move, yet the submission went out and its answer was lost.
    const other = createMockBrowserGIWAClient({ eth_sendTransaction: () => { throw new Error('connection closed'); } });
    const { client } = browserWallet({});
    const delegated = {
      ...client,
      walletClient: client.walletClient!.extend(() => ({
        sendTransaction: (args: Parameters<typeof other.walletClient.sendTransaction>[0]) => other.walletClient!.sendTransaction(args),
      })),
    } as typeof client;
    await expect(transferEth(delegated, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  function deepFreeze<T>(value: T, seen = new Set<unknown>()): T {
    if (value === null || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze((value as Record<PropertyKey, unknown>)[key], seen);
    return Object.freeze(value);
  }

  it("keeps working when the app freezes the wallet client's transport", async () => {
    const abort = () => new DOMException('This operation was aborted', 'AbortError');
    const lost = browserWallet({ eth_sendTransaction: () => { throw abort(); } });
    deepFreeze(lost.client.walletClient!.transport);
    await expect(transferEth(lost.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
    const stopped = browserWallet({ eth_chainId: () => { throw abort(); } });
    deepFreeze(stopped.client.walletClient!.transport);
    await expect(transferEth(stopped.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it('keeps a lost submission unconfirmed on a copy of the client', async () => {
    const { client } = browserWallet({ eth_sendTransaction: () => { throw new Error('connection closed'); } });
    const copy = {
      ...client,
      walletClient: { ...client.walletClient!, transport: structuredClone({ ...client.walletClient!.transport, request: undefined }) },
    } as unknown as typeof client;
    (copy.walletClient as { sendTransaction: unknown }).sendTransaction = client.walletClient!.sendTransaction;
    await expect(transferEth(copy, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it('does not loop on a wallet error whose causes form a cycle', async () => {
    // (Classified directly: viem's own handling of such an error is not ours.)
    const a = new Error('connection closed');
    const b = new Error('wrapped', { cause: a });
    (a as { cause?: unknown }).cause = b;
    await expect(submit(() => Promise.reject(a), 'transaction', { account: { type: 'json-rpc' } })).rejects.toBe(a);
  });

  // A private-key account over custom(provider): the provider's errors carry no
  // request body, so only the SDK's guard can tell the submission's failure from
  // one before it.
  function localOverCustom(answers: Record<string, (params?: unknown[]) => unknown>) {
    const base: Record<string, (params?: unknown[]) => unknown> = {
      eth_chainId: () => '0x' + giwaSepolia.id.toString(16),
      eth_getTransactionCount: () => '0x0',
      eth_maxPriorityFeePerGas: () => '0x1',
      eth_estimateGas: () => '0x5208',
      eth_gasPrice: () => '0x1',
      eth_getBlockByNumber: () => ({ baseFeePerGas: '0x1', number: '0x1', hash: '0x' + 'cc'.repeat(32), timestamp: '0x1', gasLimit: '0x1C9C380', gasUsed: '0x0' }),
    };
    const provider = {
      request: async ({ method, params }: { method: string; params?: unknown[] }) => {
        const answer = answers[method] ?? base[method];
        if (!answer) throw Object.assign(new Error(`The method ${method} does not exist`), { code: -32601 });
        return answer(params);
      },
    };
    return createGIWAClient({
      account: createLocalAccount({ privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' }),
      transport: custom(provider),
    });
  }

  it('is TX_NOT_CONFIRMED when a custom transport loses the answer to eth_sendRawTransaction', async () => {
    const client = localOverCustom({ eth_sendRawTransaction: () => { throw new Error('connection closed'); } });
    await expect(transferEth(client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TX_NOT_CONFIRMED });
  });

  it.each([
    ['closes', () => new SocketClosedError({ url: 'wss://rpc.test' })],
    ['fails the request', () => new WebSocketRequestError({ url: 'wss://rpc.test', cause: new Error('socket hang up') })],
  ])('is TX_NOT_CONFIRMED, with the signed hash, when a WebSocket %s on eth_sendRawTransaction', async (_, failure) => {
    // The signed bytes the submission carried, to check the reported hash against.
    let raw = '0x' as `0x${string}`;
    const client = localOverCustom({
      eth_sendRawTransaction: (params) => { raw = params![0] as `0x${string}`; throw failure(); },
    });
    const error = await transferEth(client, { to: TO, amount: 1n }).catch((e) => e);
    expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
    expect(error.details).toEqual({ hash: keccak256(raw) });
    expect(error.message).toContain(`Transaction ${keccak256(raw)} may have been accepted`);
  });

  it.each([
    ['closes', () => new SocketClosedError({ url: 'wss://rpc.test' })],
    ['fails the request', () => new WebSocketRequestError({ url: 'wss://rpc.test', cause: new Error('socket hang up') })],
  ])('stays TRANSFER_FAILED when a WebSocket %s during gas estimation, before the submission', async (_, failure) => {
    const client = localOverCustom({
      eth_estimateGas: () => { throw failure(); },
      eth_sendRawTransaction: () => '0x' + 'ab'.repeat(32),
    });
    await expect(transferEth(client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TRANSFER_FAILED });
  });

  it('stays TRANSFER_FAILED when a custom transport drops the connection before the submission (gas estimation)', async () => {
    const client = localOverCustom({
      eth_estimateGas: () => { throw new Error('connection closed'); },
      eth_sendRawTransaction: () => '0x' + 'ab'.repeat(32),
    });
    await expect(transferEth(client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TRANSFER_FAILED });
  });

  it('is TX_NOT_CONFIRMED, without a hash, when the wallet answers eth_sendTransaction with no hash', async () => {
    const wallet = browserWallet({ eth_sendTransaction: () => null });
    const error = await transferEth(wallet.client, { to: TO, amount: 1n }).catch((e) => e);
    expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
    expect(error.details).toBeUndefined();
  });

  it("leaves a wallet's other refusals alone: TRANSFER_FAILED", async () => {
    const wallet = browserWallet({
      eth_sendTransaction: () => { throw Object.assign(new Error('insufficient funds for gas * price + value'), { code: -32000 }); },
    });
    await expect(transferEth(wallet.client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TRANSFER_FAILED });
  });

  it('keeps a code-less failure of a private-key account a failure (its requests are recorded and classified as such)', async () => {
    const client = createMockGIWAClient({
      eth_getTransactionCount: () => '0x0',
      eth_chainId: () => '0x164AE',
      eth_maxPriorityFeePerGas: () => '0x1',
      eth_estimateGas: () => { throw new Error('connection closed'); },
    });
    await expect(transferEth(client, { to: TO, amount: 1n })).rejects.toMatchObject({ code: GIWAErrorCode.TRANSFER_FAILED });
  });

  it('stays TRANSFER_FAILED when the node rejected the transaction', async () => {
    const client = createMockGIWAClient({
      eth_getTransactionCount: () => '0x0',
      eth_chainId: () => '0x164AE',
      eth_maxPriorityFeePerGas: () => '0x1',
      eth_estimateGas: () => '0x5208',
      eth_getBlockByNumber: () => ({ baseFeePerGas: '0x1', number: '0x1', hash: '0x' + 'cc'.repeat(32), timestamp: '0x1', gasLimit: '0x1C9C380', gasUsed: '0x0' }),
      eth_sendRawTransaction: () => {
        throw new RpcRequestError({ body: send('eth_sendRawTransaction'), error: { code: -32000, message: 'nonce too low' }, url: URL });
      },
    });
    const error = await transferEth(client, { to: TO, amount: 1n }).catch((e) => e);
    expect(error.code).toBe(GIWAErrorCode.TRANSFER_FAILED);
  });

  it('is TX_NOT_CONFIRMED for a UserOperation whose submission answer was lost', async () => {
    const client = createMockSmartGIWAClient({
      sendUserOperation: async () => { throw new TimeoutError({ body: send('eth_sendUserOperation'), url: URL }); },
    });
    await expect(transferEth(client, { to: TO, amount: 1n })).rejects.toMatchObject({
      code: GIWAErrorCode.TX_NOT_CONFIRMED,
    });
  });

  it('stays a failure for a UserOperation the bundler rejected', async () => {
    const client = createMockSmartGIWAClient({
      sendUserOperation: async () => {
        throw new RpcRequestError({ body: send('eth_sendUserOperation'), error: { code: -32500, message: 'AA21 didn\'t pay prefund' }, url: URL });
      },
    });
    await expect(transferEth(client, { to: TO, amount: 1n })).rejects.toMatchObject({
      code: GIWAErrorCode.TRANSFER_FAILED,
    });
  });
});


describe('a private-key account over a fallback transport', () => {
  const TO = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  const CHAIN_ID = '0x' + giwaSepolia.id.toString(16);
  const account = createLocalAccount({ privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' });

  /** A local node that records the methods it got; reads fail with 503 when `readsDown`. */
  async function node(onSend: (res: ServerResponse, id: unknown, raw: string) => void, { readsDown = false } = {}) {
    const methods: string[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const { id, method, params } = JSON.parse(body);
        methods.push(method);
        if (method === 'eth_sendRawTransaction') return onSend(res, id, params[0]);
        if (readsDown) { res.writeHead(503); return res.end(); }
        const result = ({
          eth_chainId: CHAIN_ID,
          eth_getTransactionCount: '0x0',
          eth_maxPriorityFeePerGas: '0x1',
          eth_estimateGas: '0x5208',
          eth_gasPrice: '0x1',
          eth_getBlockByNumber: { baseFeePerGas: '0x1', number: '0x1', hash: '0x' + 'cc'.repeat(32), timestamp: '0x1', gasLimit: '0x1C9C380', gasUsed: '0x0' },
        } as Record<string, unknown>)[method] ?? null;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      });
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    return {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      methods,
      close: async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)); },
    };
  }
  const rejectsWith = (message: string) => (res: ServerResponse, id: unknown) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message } }));
  };

  it("sends the signed transaction to the first transport only: its lost answer is TX_NOT_CONFIRMED with the hash, not the next one's 'nonce too low'", async () => {
    let raw = '0x' as `0x${string}`;
    // The first node takes the transaction and drops the connection; the second
    // would answer "nonce too low" once the first one's transaction reached it.
    const a = await node((res, _id, sent) => { raw = sent as `0x${string}`; res.socket?.destroy(); });
    const b = await node(rejectsWith('nonce too low'));
    try {
      const client = createGIWAClient({ account, transport: fallback([http(a.url, { retryCount: 0 }), http(b.url, { retryCount: 0 })]) });
      const error = await transferEth(client, { to: TO, amount: 1n }).catch((e) => e);
      expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
      expect(error.details).toEqual({ hash: keccak256(raw) });
      expect(a.methods).toContain('eth_sendRawTransaction');
      expect(b.methods).not.toContain('eth_sendRawTransaction');
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('follows a fallback nested first in another down to one RPC', async () => {
    let raw = '0x' as `0x${string}`;
    const a = await node((res, _id, sent) => { raw = sent as `0x${string}`; res.socket?.destroy(); });
    const b = await node(rejectsWith('nonce too low'));
    const c = await node(rejectsWith('nonce too low'));
    try {
      const transport = fallback([fallback([http(a.url, { retryCount: 0 }), http(b.url, { retryCount: 0 })]), http(c.url, { retryCount: 0 })]);
      const error = await transferEth(createGIWAClient({ account, transport }), { to: TO, amount: 1n }).catch((e) => e);
      expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
      expect(error.details).toEqual({ hash: keccak256(raw) });
      expect(b.methods).not.toContain('eth_sendRawTransaction');
      expect(c.methods).not.toContain('eth_sendRawTransaction');
    } finally {
      await a.close();
      await b.close();
      await c.close();
    }
  });

  it.each([
    ['no hash (result: null)', () => null],
    ["another transaction's hash", () => '0x' + 'ab'.repeat(32)],
  ])('is TX_NOT_CONFIRMED, with the signed hash, when the node answers the submission with %s', async (_, result) => {
    // Not an answer about this transaction: it may have been taken all the same.
    let raw = '0x' as `0x${string}`;
    const a = await node((res, id, sent) => {
      raw = sent as `0x${string}`;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: result() }));
    });
    try {
      const error = await transferEth(createGIWAClient({ account, rpcUrl: a.url }), { to: TO, amount: 1n }).catch((e) => e);
      expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
      expect(error.details).toEqual({ hash: keccak256(raw) });
    } finally {
      await a.close();
    }
  });

  it('still reads through the fallback: a request the first transport fails goes on to the next', async () => {
    const a = await node((res, id, sent) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id, result: keccak256(sent as `0x${string}`) })); }, { readsDown: true });
    const b = await node(rejectsWith('should not be sent here'));
    try {
      const transport = guardWalletSubmissions(
        fallback([http(a.url, { retryCount: 0 }), http(b.url, { retryCount: 0 })]),
        { refuseFallback: false },
      )({ chain: giwaSepolia });
      expect(await transport.request({ method: 'eth_chainId' })).toBe(CHAIN_ID);
      expect(b.methods).toEqual(['eth_chainId']);
      expect(await transport.request({ method: 'eth_sendRawTransaction', params: ['0x02f8'] })).toBe(keccak256('0x02f8'));
      expect(b.methods).toEqual(['eth_chainId']);
    } finally {
      await a.close();
      await b.close();
    }
  });
});

describe('signedTransactionHash', () => {
  // An EIP-4844 body with its signature (field values do not matter to the hash).
  const body = ['0x0164ce', '0x07', '0x01', '0x02', '0x5208', '0x' + '22'.repeat(20), '0x', '0x', [], '0x01', ['0x01' + '00'.repeat(31)], '0x', '0x01', '0x02'] as never;
  const canonical = concatHex(['0x03', toRlp(body)]);
  // What eth_sendRawTransaction carries: the body with its blobs, commitments and proofs.
  const network = concatHex(['0x03', toRlp([body, ['0x' + 'aa'.repeat(32)], ['0x' + 'bb'.repeat(48)], ['0x' + 'cc'.repeat(48)]] as never)]);

  it('hashes a blob transaction sent in its network form by its signed body, without the sidecar', () => {
    expect(signedTransactionHash(network)).toBe(keccak256(canonical));
    expect(signedTransactionHash(canonical)).toBe(keccak256(canonical));
  });

  it("takes the node's hash of a blob transaction as its answer, not as lost", () => {
    expect(() => checkSubmissionAnswer('eth_sendRawTransaction', [network], keccak256(canonical))).not.toThrow();
    expect(() => checkSubmissionAnswer('eth_sendRawTransaction', [network], keccak256(network))).toThrow();
  });

  it('hashes any other transaction as sent, and nothing that is not hex', () => {
    expect(signedTransactionHash('0x02f8')).toBe(keccak256('0x02f8'));
    expect(signedTransactionHash('0x03zz')).toBeUndefined();
    expect(signedTransactionHash('0x03')).toBe(keccak256('0x03'));
    expect(signedTransactionHash(42)).toBeUndefined();
  });
});

describe('a lost UserOperation submission', () => {
  const ENTRY_POINT = '0x0000000071727De22E5E9d8BAf0edAc6f37da032';
  const op = {
    sender: '0x' + '11'.repeat(20), nonce: '0x5', callData: '0x1234', callGasLimit: '0x10', verificationGasLimit: '0x20',
    preVerificationGas: '0x30', maxFeePerGas: '0x40', maxPriorityFeePerGas: '0x50', signature: '0x' + 'ab'.repeat(65),
  };
  const lost = (entryPoint = ENTRY_POINT) => new HttpRequestError({ body: { method: 'eth_sendUserOperation', params: [op, entryPoint] }, url: URL });
  const smart = { account: { type: 'smart', entryPoint: { address: ENTRY_POINT, version: '0.7' } }, chain: { id: giwaSepolia.id } };

  it("keeps the operation's hash — the one the bundler would have answered with — in details.userOpHash", async () => {
    const expected = getUserOperationHash({ chainId: giwaSepolia.id, entryPointAddress: ENTRY_POINT, entryPointVersion: '0.7', userOperation: formatUserOperation(op as never) as never });
    const error = await submit(() => Promise.reject(lost()), 'UserOperation', smart).catch((e) => e);
    expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
    expect(error.details).toEqual({ userOpHash: expected });
    expect(error.message).toContain(`UserOperation ${expected} may have been accepted`);
  });

  it('hashes a v0.9 paymaster signature the same whether it rides in paymasterData or its own field', async () => {
    const MAGIC = '0x22e325a297439656';
    const paymasterSig = ('0x' + 'cd'.repeat(65)) as `0x${string}`;
    const paid = { ...op, paymaster: '0x' + '22'.repeat(20), paymasterVerificationGasLimit: '0x60', paymasterPostOpGasLimit: '0x70', paymasterData: '0xdead' };
    const separate = { ...paid, paymasterSignature: paymasterSig };
    const inline = { ...paid, paymasterData: concatHex(['0xdead', paymasterSig, pad(numberToHex(size(paymasterSig)), { size: 2 }), MAGIC]) };
    const v09 = { account: { type: 'smart', entryPoint: { address: ENTRY_POINT, version: '0.9' } }, chain: { id: giwaSepolia.id } };
    // viem's hash of the separate form: what the EntryPoint's getUserOpHash gives (the signature is not hashed).
    const expected = getUserOperationHash({ chainId: giwaSepolia.id, entryPointAddress: ENTRY_POINT, entryPointVersion: '0.9', userOperation: formatUserOperation(separate as never) as never });
    for (const operation of [separate, inline]) {
      const error = await submit(() => Promise.reject(new HttpRequestError({ body: { method: 'eth_sendUserOperation', params: [operation, ENTRY_POINT] }, url: URL })), 'UserOperation', v09).catch((e) => e);
      expect(error.details).toEqual({ userOpHash: expected });
    }
    // paymasterData that only looks like it carries one (a length past its start) is hashed as sent.
    const short = { ...paid, paymasterData: concatHex(['0xffff', MAGIC]) };
    const asSent = getUserOperationHash({ chainId: giwaSepolia.id, entryPointAddress: ENTRY_POINT, entryPointVersion: '0.9', userOperation: formatUserOperation(short as never) as never });
    const error = await submit(() => Promise.reject(new HttpRequestError({ body: { method: 'eth_sendUserOperation', params: [short, ENTRY_POINT] }, url: URL })), 'UserOperation', v09).catch((e) => e);
    expect(error.details).toEqual({ userOpHash: asSent });
  });

  it.each([
    ['another EntryPoint than the account\'s', () => submit(() => Promise.reject(lost('0x' + '99'.repeat(20))), 'UserOperation', smart)],
    ['no chain id to hash with', () => submit(() => Promise.reject(lost()), 'UserOperation', { account: smart.account })],
    ['no client', () => submit(() => Promise.reject(lost()), 'UserOperation')],
  ])('has no userOpHash with %s — still TX_NOT_CONFIRMED', async (_, run) => {
    const error = await run().catch((e) => e);
    expect(error.code).toBe(GIWAErrorCode.TX_NOT_CONFIRMED);
    expect(error.details).toBeUndefined();
  });
});
