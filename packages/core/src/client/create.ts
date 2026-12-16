import type { Chain } from 'viem';
import {
  createPublicClient,
  createWalletClient,
  http,
} from 'viem';
import { giwaSepolia } from 'viem/chains';
import { publicActionsL2 } from 'viem/op-stack';
import { createBundlerClient } from 'viem/account-abstraction';

import { guardWalletSubmissions } from '../actions/submission';
import { rememberSignedTransactions } from '../actions/transaction/signed';
import { GIWAError } from '../errors/giwa-error';
import { GIWAErrorCode } from '../errors/types';
import type { CreateGIWAClientParams, GIWAClient } from './types';

/**
 * Create a GIWA client that bundles read and write capabilities.
 *
 * Accepts both EOA (LocalAccount) and SmartAccount. When a SmartAccount is
 * provided, `bundlerUrl` is required and a BundlerClient is created instead
 * of a WalletClient.
 *
 * @example
 * ```ts
 * // EOA
 * const client = createGIWAClient({ account: localAccount });
 * await transferEth(client, { to: '0x...', amount: '1.0' });
 *
 * // Browser wallet (EIP-1193) — the wallet signs, not this SDK
 * const client = createGIWAClient({
 *   account: { address, type: 'json-rpc' },
 *   transport: custom(window.ethereum),
 * });
 * await transferEth(client, { to: '0x...', amount: '1.0' });
 *
 * // Smart Account
 * const client = createGIWAClient({
 *   account: smartAccount,
 *   bundlerUrl: 'https://bundler.example.com',
 * });
 * await transferEth(client, { to: '0x...', amount: '1.0' });
 * ```
 */
export function createGIWAClient(params: CreateGIWAClientParams): GIWAClient {
  const { account, chain = giwaSepolia, rpcUrl, transport: customTransport } = params;

  if (!account) {
    throw new GIWAError({
      code: GIWAErrorCode.CLIENT_MISSING_ACCOUNT,
      message: 'Account is required to create a GIWA client.',
    });
  }

  // A json-rpc account carries only an address; it signs via an external
  // EIP-1193 provider. Without a custom transport we would silently fall back to
  // http(rpcUrl) and send eth_sendTransaction to a public RPC with no signer —
  // failing with an opaque error. Surface the misconfiguration up front.
  if (account.type === 'json-rpc' && !customTransport) {
    throw new GIWAError({
      code: GIWAErrorCode.CLIENT_MISSING_TRANSPORT,
      message:
        'A json-rpc account requires a custom transport (e.g. custom(window.ethereum)) ' +
        'so the browser wallet can sign. Pass `transport` alongside the json-rpc account.',
    });
  }

  const transport = customTransport ?? http(rpcUrl);
  // Over a custom transport the errors carry no request body, so the guard says
  // which request's answer was lost; a browser wallet's "already known" stops
  // the submission there (not retried by viem as wallet_sendTransaction), and its
  // transport must not be a fallback (see guardWalletSubmissions).
  const guarded = customTransport
    ? guardWalletSubmissions(transport, { refuseFallback: account.type === 'json-rpc' })
    : transport;
  // A private-key account's signed transactions are remembered, so that the wait
  // for one can find a replacement even if the node never returns the original.
  const walletTransport = account.type === 'local' ? rememberSignedTransactions(guarded) : guarded;

  try {
    // giwaSepolia is an OpStack chain whose literal type is narrower than
    // the base `Chain` type used in our params. viem's createPublicClient /
    // createWalletClient accept `Chain | undefined` via a generic constraint,
    // so we widen explicitly here. This is safe because the runtime value is
    // always a valid Chain object.
    // A json-rpc account's wallet client first: its transport is checked as viem
    // builds it (guardWalletSubmissions), before anything else is created.
    const jsonRpcWallet = account.type === 'json-rpc'
      ? createWalletClient({ account, chain: chain as Chain, transport: walletTransport })
      : undefined;

    const publicClient = createPublicClient({
      chain: chain as Chain,
      transport,
    }).extend(publicActionsL2());

    // SmartAccount path: create a BundlerClient
    if (account.type === 'smart') {
      const { bundlerUrl, paymaster, paymasterContext } = params;

      if (!bundlerUrl) {
        throw new GIWAError({
          code: GIWAErrorCode.AA_BUNDLER_CLIENT_FAILED,
          message: 'bundlerUrl is required when using a SmartAccount.',
        });
      }

      const bundlerClient = createBundlerClient({
        account,
        client: publicClient,
        chain: chain as Chain,
        transport: http(bundlerUrl),
        paymaster,
        paymasterContext,
      });

      return {
        publicClient,
        bundlerClient,
        account,
        chain,
        address: account.address,
      };
    }

    // EOA path: create a WalletClient
    const walletClient = jsonRpcWallet ?? createWalletClient({
      account,
      chain: chain as Chain,
      transport: walletTransport,
    });

    return {
      publicClient,
      walletClient,
      account,
      chain,
      address: account.address,
    };
    /* c8 ignore start -- defensive: viem client creation rarely throws */
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.CLIENT_CREATION_FAILED,
      message: 'Failed to create GIWA client.',
      cause: error instanceof Error ? error : undefined,
    });
  }
  /* c8 ignore stop */
}
