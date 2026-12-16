import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import 'dotenv/config';
import open from 'open';
import { createPublicClient, http as viemHttp, isAddress } from 'viem';
import type { Hex } from 'viem';
import { getCode, readContract } from 'viem/actions';
import { giwaSepolia } from 'viem/chains';

import {
  credentialToOwner,
  toPasskeyAccount,
  toGIWASmartAccount,
  createGIWAClient,
  transferEth,
} from '@giwa-io/core';
import type { GIWAClient } from '@giwa-io/core';

import {
  createBridgeGetFn,
  getPendingRequest,
  submitSignResponse,
  SigningAbortedError,
} from './bridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Listen port.
 *
 * Validated rather than coerced: `Number('abc')` is `NaN`, which would make the
 * allow-list below read `http://localhost:NaN` and reject every real Origin — the
 * CSRF check would look present while matching nothing.
 */
const PORT = (() => {
  const raw = process.env.PORT ?? '3000';
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    console.error(`PORT must be an integer between 1 and 65535, got "${raw}"`);
    process.exit(1);
  }
  return parsed;
})();

/**
 * Open a browser on startup only when asked.
 *
 * Unconditionally calling `open()` makes the server unusable in CI, containers, and
 * any headless shell — and it steals focus every restart, including restarts where
 * the config is incomplete and the page can only render an error.
 */
const OPEN_BROWSER = process.env.OPEN_BROWSER === 'true';

/**
 * Maximum request body size.
 *
 * Every endpoint here takes a small JSON object. Without a cap, a single request
 * can grow the buffer until the process runs out of memory.
 */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Origins allowed to call the API. Only the page this server serves.
 *
 * Built through `URL.origin` rather than string interpolation because a browser omits
 * the port from `Origin` when it is the scheme default — on port 80 it sends
 * `http://localhost`, which would never match a hand-built `http://localhost:80`.
 * Normalising both sides the same way makes the comparison hold at any port.
 */
const ALLOWED_ORIGINS = new Set([
  new URL(`http://localhost:${PORT}`).origin,
  new URL(`http://127.0.0.1:${PORT}`).origin,
]);

const FACTORY_ADDRESS = process.env.FACTORY_ADDRESS as Hex;
const BUNDLER_URL = process.env.BUNDLER_URL!;
const RPC_URL = process.env.RPC_URL;

if (!FACTORY_ADDRESS || !BUNDLER_URL) {
  console.error('FACTORY_ADDRESS and BUNDLER_URL are required in .env');
  process.exit(1);
}

if (!isAddress(FACTORY_ADDRESS, { strict: false })) {
  // Caught here rather than surfacing as an opaque ABI decode failure on the first
  // contract read.
  console.error(`FACTORY_ADDRESS is not a valid address: ${FACTORY_ADDRESS}`);
  process.exit(1);
}

// Verify factory's EntryPoint matches our expected EP v0.9 on startup
(async () => {
  try {
    const verifyClient = createPublicClient({ chain: giwaSepolia, transport: viemHttp(RPC_URL) });

    const implementation = await readContract(verifyClient, {
      address: FACTORY_ADDRESS,
      abi: [{ type: 'function', name: 'IMPLEMENTATION', inputs: [], outputs: [{ type: 'address' }], stateMutability: 'view' }] as const,
      functionName: 'IMPLEMENTATION',
    });
    console.log('[startup] Factory IMPLEMENTATION:', implementation);

    const epAddr = await readContract(verifyClient, {
      address: implementation,
      abi: [{ type: 'function', name: 'ENTRY_POINT', inputs: [], outputs: [{ type: 'address' }], stateMutability: 'view' }] as const,
      functionName: 'ENTRY_POINT',
    });
    console.log('[startup] Implementation ENTRY_POINT:', epAddr);
    console.log('[startup] Expected EP v0.9:          0x433709009B8330FDa32311DF1C2AFA402eD8D009');

    if (epAddr.toLowerCase() !== '0x433709009B8330FDa32311DF1C2AFA402eD8D009'.toLowerCase()) {
      console.error('[startup] ⚠️  EntryPoint MISMATCH! The factory was deployed with a different EntryPoint.');
      console.error('[startup] This will cause "Invalid account signature" because the hash computation differs.');
    } else {
      console.log('[startup] ✓ EntryPoint matches EP v0.9');
    }
  } catch (err) {
    console.warn('[startup] Could not verify factory EntryPoint:', (err as Error).message);
  }
})();

// --- State ---
let smartAccountAddress: string | null = null;
let giwaClient: GIWAClient | null = null;

// --- Helpers ---
function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        aborted = true;
        // Discard the rest instead of pausing: an unread body leaves the socket
        // occupied, and `req.destroy()` would take the 413 response with it. The
        // handler marks the response `Connection: close` so the half-read request
        // does not get reused.
        req.resume();
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      body += chunk.toString();
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function json(
  res: http.ServerResponse,
  data: unknown,
  status = 200,
  extraHeaders: http.OutgoingHttpHeaders = {},
) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    // Keep the browser from re-interpreting a response as another type.
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

/**
 * Reject cross-origin API calls.
 *
 * None of these endpoints authenticate the caller, and `POST /api/send` sends an
 * on-chain transaction. Any page in the browser could therefore submit one: a
 * `text/plain` POST is a CORS "simple request", so it is delivered without a
 * preflight and the missing response headers never come into play.
 *
 * Two checks close that path. Requiring `application/json` forces a preflight,
 * which this server never approves. Checking `Origin` rejects anything from
 * another page even if it does preflight. Requests with no `Origin` (curl, the
 * page's own navigation) are allowed through — this is a local demo, not an
 * authenticated service.
 */
function isRequestAllowed(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    // Normalise the incoming value too: a client may send a trailing slash or an
    // explicit default port, both of which `URL.origin` collapses to the same form
    // the allow-list holds. An unparseable Origin is rejected.
    let normalized: string;
    try {
      normalized = new URL(origin).origin;
    } catch {
      return false;
    }
    if (!ALLOWED_ORIGINS.has(normalized)) return false;
  }

  if (req.method === 'POST') {
    const contentType = req.headers['content-type'] ?? '';
    if (!contentType.startsWith('application/json')) return false;
  }
  return true;
}

// --- Server ---
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url!, `http://localhost:${PORT}`);

  if (!isRequestAllowed(req)) {
    json(res, { error: 'Forbidden' }, 403);
    return;
  }

  try {
    // Serve static HTML
    if (req.method === 'GET' && url.pathname === '/') {
      const htmlPath = path.resolve(__dirname, '../public/index.html');
      const html = fs.readFileSync(htmlPath, 'utf-8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(html);
      return;
    }

    // GET /api/account
    if (req.method === 'GET' && url.pathname === '/api/account') {
      json(res, { address: smartAccountAddress });
      return;
    }

    // POST /api/credential — Create a smart account from the browser credential
    if (req.method === 'POST' && url.pathname === '/api/credential') {
      const body = JSON.parse(await readBody(req));
      const { id, publicKey } = body as { id: string; publicKey: Hex };

      console.log('[credential] id:', id);
      console.log('[credential] publicKey:', publicKey);

      const owner = credentialToOwner({ publicKey });
      console.log('[credential] owner:', owner);

      const bridgeGetFn = createBridgeGetFn();
      const passkeyAccount = toPasskeyAccount({
        credential: { id, publicKey },
        getFn: bridgeGetFn as any,
        rpId: 'localhost',
      });

      const client = createPublicClient({
        chain: giwaSepolia,
        transport: viemHttp(RPC_URL),
      });

      const smartAccount = await toGIWASmartAccount({
        client,
        owners: [owner],
        signer: passkeyAccount,
        factoryAddress: FACTORY_ADDRESS,
      });

      smartAccountAddress = await smartAccount.getAddress();
      console.log('[credential] Smart Account Address:', smartAccountAddress);

      // On-chain verification: check if account is deployed and validate stored owner
      try {
        const code = await getCode(client, { address: smartAccountAddress as `0x${string}` });
        console.log('[verify] Account deployed:', !!code && code !== '0x');

        if (code && code !== '0x') {
          const storedOwner = await readContract(client, {
            address: smartAccountAddress as `0x${string}`,
            abi: [{ type: 'function', name: 'ownerAtIndex', inputs: [{ type: 'uint256' }], outputs: [{ type: 'bytes' }], stateMutability: 'view' }] as const,
            functionName: 'ownerAtIndex',
            args: [0n],
          });
          console.log('[verify] Stored owner at index 0:', storedOwner);
          console.log('[verify] Expected owner:', publicKey);
          console.log('[verify] Owner match:', storedOwner === publicKey);

          const epAddr = await readContract(client, {
            address: smartAccountAddress as `0x${string}`,
            abi: [{ type: 'function', name: 'entryPoint', inputs: [], outputs: [{ type: 'address' }], stateMutability: 'view' }] as const,
            functionName: 'entryPoint',
          });
          console.log('[verify] On-chain EntryPoint:', epAddr);
          console.log('[verify] Expected EntryPoint: 0x433709009B8330FDa32311DF1C2AFA402eD8D009');
        }
      } catch (err) {
        console.log('[verify] Account not deployed yet (first UserOp will deploy it)');
      }

      giwaClient = createGIWAClient({
        account: smartAccount,
        bundlerUrl: BUNDLER_URL,
        rpcUrl: RPC_URL,
      });

      json(res, { address: smartAccountAddress });
      return;
    }

    // POST /api/send — Send a transaction
    if (req.method === 'POST' && url.pathname === '/api/send') {
      if (!giwaClient) {
        json(res, { error: 'Smart account not initialized' }, 400);
        return;
      }

      const body = JSON.parse(await readBody(req));
      const { to, value } = body as { to: Hex; value: string };

      console.log('[send] to:', to, 'value:', value);

      const result = await transferEth(giwaClient, {
        to,
        amount: value,
      });

      console.log('[send] txHash:', result.hash);
      json(res, { txHash: result.hash });
      return;
    }

    // GET /api/sign-request — Polled by the browser
    if (req.method === 'GET' && url.pathname === '/api/sign-request') {
      const pending = getPendingRequest();
      json(res, { pending });
      return;
    }

    // POST /api/sign-response — Receives the browser's WebAuthn assertion
    if (req.method === 'POST' && url.pathname === '/api/sign-response') {
      const body = JSON.parse(await readBody(req));
      console.log('[sign-response] received assertion');
      try {
        submitSignResponse(body);
      } catch (err) {
        // A mismatched id or malformed payload is the caller's error, not ours.
        // The pending request is left intact on a mismatch, so a stray POST cannot
        // cancel a signing flow that is legitimately in progress.
        console.error('[sign-response] rejected:', (err as Error).message);
        json(res, { error: (err as Error).message }, 400);
        return;
      }
      json(res, { ok: true });
      return;
    }

    // 404
    json(res, { error: 'Not found' }, 404);
  } catch (err) {
    // Full detail to the server console only. `String(err)` in the response body
    // would ship viem's message, which embeds the RPC/bundler URL — and those
    // often carry an API key — along with local file paths.
    if (err instanceof SigningAbortedError) {
      // Expected outcome, not a fault: the user dismissed the passkey prompt, the
      // request expired, or a newer one replaced it. Answering with a generic 500
      // would leave the page unable to say what happened. The message is ours, so it
      // is safe to return.
      console.log('[send] signing aborted:', err.message);
      json(res, { error: err.message }, 409);
      return;
    }

    console.error('[server error]', err);
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status === 413) {
      // The request body was only partly read, so this connection cannot be reused
      // safely — the unread remainder would be parsed as the start of the next
      // request. Close it after answering.
      json(res, { error: 'Request body too large' }, 413, { Connection: 'close' });
      return;
    }
    json(res, { error: 'Internal server error' }, status);
  }
});

// Bind to loopback: no endpoint here authenticates the caller, and the default
// binding accepts connections from anywhere on the network.
server.listen(PORT, '127.0.0.1', () => {
  console.log(`\nGIWA Passkey AA Example`);
  console.log(`Server running at http://localhost:${PORT}`);
  console.log('Local demo only — do not expose this server or use it in production.\n');
  if (OPEN_BROWSER) open(`http://localhost:${PORT}`);
  else console.log('Set OPEN_BROWSER=true to open a browser automatically.\n');
});
