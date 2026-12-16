/**
 * getFn Bridge — Delegates signing between the server (toPasskeyAccount) and
 * the browser (navigator.credentials.get).
 *
 * Flow:
 *  1. sendTransaction -> signer.sign() -> getFn(options) is called
 *  2. getFn creates a Promise and stores the serialized options with a request id
 *  3. The browser polls GET /api/sign-request -> receives { id, publicKey }
 *  4. The browser calls navigator.credentials.get() -> POST /api/sign-response
 *     with that id
 *  5. submitSignResponse matches the id and resolves the getFn Promise
 *
 * **Single-user local demo.** One signing request is tracked at a time: a second
 * `getFn` call while one is outstanding rejects the first rather than silently
 * replacing it. A real service would key pending requests by session.
 *
 * The request id is what ties a response back to the request that is waiting. It
 * does not authenticate the caller — anyone who can reach this server can post a
 * response, which is why the server binds to loopback and checks Origin. What the
 * id does prevent is a stray or replayed POST resolving an unrelated request, and
 * it lets a mismatched response be rejected instead of consumed.
 */

interface PendingRequest {
  id: string;
  options: object;
  resolve: (credential: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

let pending: PendingRequest | null = null;
let requestCounter = 0;

/**
 * How long a signing request stays open.
 *
 * Nothing calls `/api/sign-response` if the user dismisses the passkey prompt or
 * closes the tab, so without a deadline the request — and the `/api/send` call
 * awaiting it — would sit there until some later signing request displaced it.
 *
 * Two minutes: the browser polls for up to 60s to pick the request up, and the user
 * then needs time to approve on the authenticator.
 */
const REQUEST_TIMEOUT_MS = 120_000;

/**
 * Error raised when a signing request ends without an assertion.
 *
 * Tagged so the HTTP layer can tell it apart from a genuine server fault: a user
 * dismissing the passkey prompt is an expected outcome, and answering it with
 * "Internal server error" leaves them with nothing to act on.
 */
export class SigningAbortedError extends Error {
  readonly name = 'SigningAbortedError';
}

/**
 * Drop the pending request and reject its caller.
 *
 * Every exit that is not a completed signature goes through here — timeout, a newer
 * request superseding this one, or a malformed response — so the three effects that
 * must happen together (clear the slot, cancel the timer, reject the caller) cannot
 * drift apart.
 */
function failPending(reason: string): void {
  if (!pending) return;
  const current = pending;
  pending = null;
  clearTimeout(current.timer);
  current.reject(new SigningAbortedError(reason));
}

function toBase64Url(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): ArrayBuffer {
  const base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function serializeOptions(options: CredentialRequestOptions): object {
  const publicKey = options.publicKey!;
  return {
    publicKey: {
      ...publicKey,
      challenge: toBase64Url(publicKey.challenge as ArrayBuffer),
      allowCredentials: publicKey.allowCredentials?.map((c) => ({
        ...c,
        id: toBase64Url(c.id as ArrayBuffer),
      })),
    },
  };
}

/** Read a required base64url field, naming the field if it is missing or not a string. */
function requireBase64Url(source: Record<string, unknown>, field: string): ArrayBuffer {
  const value = source[field];
  if (typeof value !== 'string' || value === '') {
    throw new Error(`Sign response is missing "${field}"`);
  }
  return fromBase64Url(value);
}

function deserializeCredential(response: unknown): unknown {
  // The body arrives from an HTTP POST, so every field is checked before use.
  // Reading through it blindly turns a malformed payload into a TypeError from
  // deep inside fromBase64Url, which says nothing about what was wrong.
  if (typeof response !== 'object' || response === null) {
    throw new Error('Sign response must be a JSON object');
  }
  const body = response as Record<string, unknown>;
  const inner = body.response;
  if (typeof inner !== 'object' || inner === null) {
    throw new Error('Sign response is missing "response"');
  }
  const innerRecord = inner as Record<string, unknown>;

  return {
    id: typeof body.id === 'string' ? body.id : '',
    rawId: requireBase64Url(body, 'rawId'),
    type: typeof body.type === 'string' ? body.type : 'public-key',
    response: {
      authenticatorData: requireBase64Url(innerRecord, 'authenticatorData'),
      clientDataJSON: requireBase64Url(innerRecord, 'clientDataJSON'),
      signature: requireBase64Url(innerRecord, 'signature'),
      userHandle:
        typeof innerRecord.userHandle === 'string' && innerRecord.userHandle !== ''
          ? fromBase64Url(innerRecord.userHandle)
          : null,
    },
    authenticatorAttachment: body.authenticatorAttachment ?? null,
    getClientExtensionResults: () => ({}),
  };
}

/** Creates a bridge function to pass as getFn to toPasskeyAccount. */
export function createBridgeGetFn(): (options?: CredentialRequestOptions) => Promise<Credential | null> {
  return (options) =>
    new Promise((resolve, reject) => {
      // A second request while one is outstanding used to overwrite the stored
      // resolve, leaving the first caller waiting forever. Reject it instead so the
      // failure is visible.
      failPending('Superseded by a newer signing request');

      requestCounter += 1;
      const id = `req-${requestCounter}`;
      const timer = setTimeout(() => {
        // Only fires if this request is still the pending one — resolving or
        // superseding clears the timer.
        failPending('Signing request timed out');
      }, REQUEST_TIMEOUT_MS);
      // Do not hold the process open waiting to expire a request nobody will answer.
      timer.unref?.();

      pending = {
        id,
        options: serializeOptions(options!),
        resolve: resolve as (credential: unknown) => void,
        reject,
        timer,
      };
    });
}

/**
 * Called from GET /api/sign-request — returns the pending signing request.
 *
 * The `id` is echoed back by the browser so a response can be matched to the
 * request that is waiting for it.
 */
export function getPendingRequest(): object | null {
  return pending ? { id: pending.id, ...pending.options } : null;
}

/**
 * Called from POST /api/sign-response — resolves the Promise with the browser assertion.
 *
 * @throws Error when nothing is pending, the id does not match, or the payload is
 * malformed. The pending request is left intact on a mismatch so a stray POST
 * cannot cancel a legitimate signing flow.
 */
export function submitSignResponse(body: unknown): void {
  if (!pending) {
    throw new Error('No signing request is pending');
  }
  const requestId =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>).requestId
      : undefined;
  if (requestId !== pending.id) {
    throw new Error('Sign response does not match the pending request');
  }

  const current = pending;
  let credential: unknown;
  try {
    credential = deserializeCredential(body);
  } catch (error) {
    // Clear first: leaving the request pending after a bad payload would hang the
    // caller that is awaiting it.
    failPending(error instanceof Error ? error.message : 'Invalid sign response');
    throw error;
  }

  pending = null;
  clearTimeout(current.timer);
  current.resolve(credential);
}
