import { describe, it, expect } from 'vitest';
import type { Hex } from 'viem';
import { toFunctionSelector } from 'viem';

import { matchWellKnownAbi } from '../../src/resources/well-known-abi';

describe('matchWellKnownAbi', () => {
  // ── ERC-20 selectors ──────────────────────────────────────────────────

  it('matches ERC-20 transfer(address,uint256)', () => {
    const selector = toFunctionSelector('function transfer(address,uint256)');
    const abi = matchWellKnownAbi(selector);
    expect(abi).not.toBeNull();
    const names = abi!.filter((i) => i.type === 'function').map((i) => ('name' in i ? i.name : ''));
    expect(names).toContain('transfer');
    expect(names).toContain('balanceOf');
    expect(names).toContain('approve');
  });

  it('matches ERC-20 approve(address,uint256)', () => {
    const selector = toFunctionSelector('function approve(address,uint256)');
    const abi = matchWellKnownAbi(selector);
    expect(abi).not.toBeNull();
  });

  // ── ERC-721 selectors ─────────────────────────────────────────────────

  it('matches ERC-721 safeTransferFrom(address,address,uint256)', () => {
    const selector = toFunctionSelector('function safeTransferFrom(address,address,uint256)');
    const abi = matchWellKnownAbi(selector);
    expect(abi).not.toBeNull();
    const names = abi!.filter((i) => i.type === 'function').map((i) => ('name' in i ? i.name : ''));
    expect(names).toContain('ownerOf');
    expect(names).toContain('safeTransferFrom');
  });

  it('matches ERC-721 ownerOf(uint256)', () => {
    const selector = toFunctionSelector('function ownerOf(uint256)');
    const abi = matchWellKnownAbi(selector);
    expect(abi).not.toBeNull();
  });

  it('matches ERC-721 transferFrom(address,address,uint256)', () => {
    const selector = toFunctionSelector('function transferFrom(address,address,uint256)');
    const abi = matchWellKnownAbi(selector);
    expect(abi).not.toBeNull();
  });

  // ── ERC-1155 selectors ────────────────────────────────────────────────

  it('matches ERC-1155 safeTransferFrom(address,address,uint256,uint256,bytes)', () => {
    const selector = toFunctionSelector('function safeTransferFrom(address,address,uint256,uint256,bytes)');
    const abi = matchWellKnownAbi(selector);
    expect(abi).not.toBeNull();
    const names = abi!.filter((i) => i.type === 'function').map((i) => ('name' in i ? i.name : ''));
    expect(names).toContain('safeBatchTransferFrom');
    expect(names).toContain('balanceOfBatch');
  });

  it('matches ERC-1155 safeBatchTransferFrom', () => {
    const selector = toFunctionSelector('function safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)');
    const abi = matchWellKnownAbi(selector);
    expect(abi).not.toBeNull();
  });

  // ── Shared selector priority ──────────────────────────────────────────

  it('returns ERC-20 ABI for shared balanceOf(address) selector (ERC-20 priority)', () => {
    const selector = toFunctionSelector('function balanceOf(address)');
    const abi = matchWellKnownAbi(selector);
    expect(abi).not.toBeNull();
    // ERC-20 ABI has 'decimals' and 'symbol'; ERC-721 does not
    const names = abi!.filter((i) => i.type === 'function').map((i) => ('name' in i ? i.name : ''));
    expect(names).toContain('decimals');
    expect(names).toContain('symbol');
  });

  // ── No match ──────────────────────────────────────────────────────────

  it('returns null for unknown selector', () => {
    const result = matchWellKnownAbi('0xdeadbeef' as Hex);
    expect(result).toBeNull();
  });

  // ── Event coverage ────────────────────────────────────────────────────

  it('ERC-20 ABI includes Transfer and Approval events', () => {
    const selector = toFunctionSelector('function transfer(address,uint256)');
    const abi = matchWellKnownAbi(selector);
    const events = abi!.filter((i) => i.type === 'event').map((i) => ('name' in i ? i.name : ''));
    expect(events).toContain('Transfer');
    expect(events).toContain('Approval');
  });

  it('ERC-721 ABI includes ApprovalForAll event', () => {
    const selector = toFunctionSelector('function ownerOf(uint256)');
    const abi = matchWellKnownAbi(selector);
    const events = abi!.filter((i) => i.type === 'event').map((i) => ('name' in i ? i.name : ''));
    expect(events).toContain('ApprovalForAll');
  });
});
