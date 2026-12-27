import { hexToBigInt, formatUnits, isAddress } from 'viem';
import { giwaSepolia } from 'viem/chains';
import { getExplorerApiUrl } from '@giwa-io/core';
import type { Hex } from 'viem';
import type { DecodedCall, DecodedLog, RawLog, TransactionInfo } from '@giwa-io/core';

import { sanitizeForTerminal } from './sanitize';

export { bigintReplacer } from './json';

/** Per-request deadline for explorer lookups. See resolveTokenInfo for rationale. */
const EXPLORER_TIMEOUT_MS = 8_000;

/** Largest `decimals` for which 10^decimals still fits in uint256. */
const MAX_TOKEN_DECIMALS = 77;

/** Strict decimal integer: no partial parse, no exponent, no sign, no whitespace. */
const DECIMAL_INT_RE = /^(0|[1-9]\d*)$/;

/**
 * Parse a `decimals` value that came from the explorer.
 *
 * `parseInt` is unusable here: it reads a prefix and drops the rest, so `"18abc"`
 * becomes 18 and `"1e5"` becomes 1 — malformed data arriving as a plausible number.
 * The whole string has to match, and the result has to be in range.
 *
 * Duplicated from `@giwa-io/core` rather than imported: the CLI's command tests mock
 * the whole core module, so importing a pure helper from it would mean every such
 * test has to keep the mock in sync or silently get `undefined`.
 */
function parseTokenDecimals(value: unknown, fallback: number): number {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= MAX_TOKEN_DECIMALS
      ? value
      : fallback;
  }
  if (typeof value !== 'string' || !DECIMAL_INT_RE.test(value)) return fallback;
  const parsed = Number(value);
  return parsed <= MAX_TOKEN_DECIMALS ? parsed : fallback;
}

// ── Arg value formatter (complex structs) ─────────────────────────────────────

function formatArgValue(value: unknown, depth = 0): string {
  if (value === null || value === undefined) return '(none)';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  // Decoded `string` arguments are contract-supplied — a transfer memo, a name, a
  // reason — so they are sanitised like every other value from that side. Numeric
  // and boolean branches above cannot carry control characters.
  if (typeof value === 'string') return sanitizeForTerminal(value);

  const pad = '  '.repeat(depth + 3);
  const closePad = '  '.repeat(depth + 2);

  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.map((item) => `${pad}${formatArgValue(item, depth + 1)}`);
    return `[\n${items.join(',\n')}\n${closePad}]`;
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return '{}';
    const lines = entries.map(([k, v]) => `${pad}${k}: ${formatArgValue(v, depth + 1)}`);
    return `[\n${lines.join('\n')}\n${closePad}]`;
  }

  return String(value);
}

// ── Token info (symbol + decimals) ───────────────────────────────────────────

export const GIWA_EXPLORER_URL = getExplorerApiUrl(giwaSepolia) ?? '';

export interface TokenInfo {
  symbol: string;
  decimals: number;
}

export async function resolveTokenInfo(address: string, explorerUrl: string): Promise<TokenInfo | null> {
  try {
    // `address` comes from decoded transfer logs, so it is validated before being
    // interpolated into the URL — an unchecked value can escape the API path.
    // `strict: false` checks the shape only: log-derived addresses are lowercase,
    // which is valid but fails EIP-55 checksum validation.
    if (!isAddress(address, { strict: false })) return null;
    const res = await fetch(`${explorerUrl}/tokens/${address}`, {
      // Bound the wait: Node's fetch would otherwise hold for its 300s default,
      // and a transaction view resolves one of these per token involved.
      signal: AbortSignal.timeout(EXPLORER_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { symbol?: string; decimals?: string | number };
    if (!data.symbol) return null;
    // The explorer sends decimals as a string, so neither the on-chain uint8 ceiling
    // nor numeric parsing can be assumed. Shared with core so both paths reject the
    // same shapes — `parseInt` would take "18abc" as 18 and "1e5" as 1.
    const decimals = parseTokenDecimals(data.decimals, 18);
    return { symbol: data.symbol, decimals };
  } catch {
    return null;
  }
}

// ── Type guard ──────────────────────────────────────────────────────────────

export function isDecodedLog(log: DecodedLog | RawLog): log is DecodedLog {
  return 'eventName' in log;
}

// ── Transfer detection & formatting ──────────────────────────────────────────

export const ERC20_TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

interface TransferSummary {
  type: 'eth' | 'erc20';
  token?: string;
  from: string;
  to: string;
  rawAmount: bigint;
  fallbackValue: string;
}

function extractTransfers(info: TransactionInfo): TransferSummary[] {
  const transfers: TransferSummary[] = [];

  // Native ETH transfer
  if (info.valueWei > 0n && info.from && info.to) {
    transfers.push({
      type: 'eth',
      from: info.from,
      to: info.to,
      rawAmount: info.valueWei,
      fallbackValue: `${info.valueEth} ETH`,
    });
  }

  // Token transfers from logs
  if (info.logs) {
    for (const log of info.logs) {
      if (isDecodedLog(log) && log.eventName === 'Transfer') {
        let from: string, to: string, rawValue: unknown;
        if (Array.isArray(log.args)) {
          // Positional args: [from, to, value]
          from = String(log.args[0] ?? '');
          to = String(log.args[1] ?? '');
          rawValue = log.args[2] ?? 0n;
        } else {
          const args = log.args as Record<string, unknown>;
          from = String(args['from'] ?? args['_from'] ?? '');
          to = String(args['to'] ?? args['_to'] ?? '');
          rawValue = args['value'] ?? args['_value'] ?? args['amount'] ?? 0n;
        }
        const rawAmount =
          typeof rawValue === 'bigint' ? rawValue : BigInt(String(rawValue) || '0');
        transfers.push({
          type: 'erc20',
          token: log.address,
          from,
          to,
          rawAmount,
          fallbackValue: rawAmount.toString(),
        });
      } else if ('topics' in log) {
        // Raw log — detect by Transfer event topic
        const raw = log as RawLog;
        if (
          raw.topics[0]?.toLowerCase() === ERC20_TRANSFER_TOPIC &&
          raw.topics.length >= 3
        ) {
          const rawAmount =
            raw.data && raw.data !== '0x' ? hexToBigInt(raw.data as Hex) : 0n;
          transfers.push({
            type: 'erc20',
            token: raw.address,
            from: `0x${raw.topics[1]!.slice(-40)}`,
            to: `0x${raw.topics[2]!.slice(-40)}`,
            rawAmount,
            fallbackValue: rawAmount.toString(),
          });
        }
      }
    }
  }

  return transfers;
}

function formatTransferValue(
  t: TransferSummary,
  tokenInfos: Map<string, TokenInfo>,
): string {
  if (t.type === 'eth') return t.fallbackValue;
  const info = tokenInfos.get(t.token?.toLowerCase() ?? '');
  // The symbol is contract-controlled, so it is sanitised before display.
  if (info) return `${formatUnits(t.rawAmount, info.decimals)} ${sanitizeForTerminal(info.symbol)}`;
  return t.fallbackValue;
}

// ── Human-readable display helpers ───────────────────────────────────────────

export const DIVIDER = '─'.repeat(62);

export function printSection(title: string): void {
  console.log('');
  console.log(DIVIDER);
  console.log(`  ${title}`);
  console.log(DIVIDER);
}

export function printField(label: string, value: string): void {
  console.log(`  ${(label + ':').padEnd(16)}  ${value}`);
}

// ── Decoded call printer ──────────────────────────────────────────────────────

function printDecodedCall(decodedCall: DecodedCall): void {
  printSection('🔧 Decoded Call');
  // The function name and parameter types come from a resolved ABI — either
  // Blockscout's or a 4byte `text_signature`. `parseTextSignatureToAbi` keeps the
  // name to `\w+`, but the parameter list between the parens is copied verbatim,
  // so a registered signature can carry control characters into this output.
  console.log(`  function:         ${sanitizeForTerminal(decodedCall.functionName)}`);
  console.log(`  selector:         ${decodedCall.selector}`);

  if (!decodedCall.args || decodedCall.args.length === 0) return;

  // 4byte signatures have no component names, so tuple ops decode as arrays.
  // Keep those values visible through the generic args renderer below.
  if (
    decodedCall.functionName === 'handleOps'
    && Array.isArray(decodedCall.args[0])
    && decodedCall.args[0].every(
      (op) => typeof op === 'object' && op !== null && 'sender' in op,
    )
  ) {
    const ops = decodedCall.args[0] as Record<string, unknown>[];
    const beneficiary = decodedCall.args[1] as string | undefined;
    console.log(`  user ops:         ${ops.length}`);
    ops.forEach((op, i) => {
      console.log('');
      console.log(`  ── UserOp [${i}] ${'─'.repeat(42 - String(i).length)}`);
      console.log(`    sender:         ${op['sender'] ?? '?'}`);
      const nonce = op['nonce'];
      console.log(
        `    nonce:          ${typeof nonce === 'bigint' ? nonce.toString() : String(nonce ?? '?')}`,
      );
      const callData = op['callData'] as string | undefined;
      if (callData && callData !== '0x') {
        const preview = callData.length > 18 ? `${callData.slice(0, 18)}…` : callData;
        console.log(
          `    callData:       ${preview}  (${Math.floor((callData.length - 2) / 2)} bytes)`,
        );
      }
      const pmData = op['paymasterAndData'] as string | undefined;
      if (pmData && pmData !== '0x') {
        console.log(`    paymaster:      0x${pmData.slice(2, 42)}…`);
      }
    });
    if (beneficiary) {
      console.log('');
      console.log(`  beneficiary:      ${beneficiary}`);
    }
    return;
  }

  // Standard args display with parameter names
  console.log(`  args:`);
  decodedCall.args.forEach((arg, i) => {
    // Parameter names come from the resolved ABI, so they are sanitised alongside
    // the function name above.
    const name = sanitizeForTerminal(decodedCall.inputs[i]?.name || `[${i}]`);
    const value = formatArgValue(arg);
    const indented = value.includes('\n') ? value.replace(/\n/g, '\n  ') : value;
    console.log(`    ${(name + ':').padEnd(14)}  ${indented}`);
  });
}

// ── Main transaction printer ──────────────────────────────────────────────────

export function printTransactionInfo(
  info: TransactionInfo,
  tokenInfos = new Map<string, TokenInfo>(),
): void {
  const statusText =
    info.status === 'success'
      ? '✅ success'
      : info.status === 'reverted'
        ? '❌ reverted'
        : '⏳ pending';

  printSection('📋 Transaction');
  printField('hash', info.hash);
  printField('from', info.from);
  printField('to', info.to ?? '(contract creation)');
  printField('value', `${info.valueEth} ETH`);
  printField('status', statusText);
  // A preconfirmed result has a block number but its block is not sealed yet,
  // so the outcome can still change. Say so next to the number rather than
  // letting it read like an included block.
  printField(
    'block',
    info.blockNumber === null
      ? 'pending'
      : info.inclusion === 'preconfirmed'
        ? `${info.blockNumber} (preconfirmed — not sealed yet)`
        : info.blockNumber.toString(),
  );
  printField('time', info.datetime ?? 'pending');
  printField('gas used', info.gasUsed?.toString() ?? 'pending');

  if (info.decodedCall) {
    printDecodedCall(info.decodedCall);
  }

  const transfers = extractTransfers(info);
  if (transfers.length > 0) {
    printSection(`💸 Transfers (${transfers.length})`);
    transfers.forEach((t, i) => {
      const typeLabel =
        t.type === 'eth' ? 'ETH' : `ERC-20  ${t.token ?? ''}`;
      console.log(`  [${i + 1}] ${typeLabel}`);
      console.log(`       from:    ${t.from}`);
      console.log(`       to:      ${t.to}`);
      console.log(`       amount:  ${formatTransferValue(t, tokenInfos)}`);
      if (i < transfers.length - 1) console.log('');
    });
  }

  console.log('');
  console.log(`  logs: ${info.logs?.length ?? 0}`);
}
