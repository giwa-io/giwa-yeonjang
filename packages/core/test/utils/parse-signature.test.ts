import { describe, it, expect } from 'vitest';

import { parseSignature, GIWAError, GIWAErrorCode } from '@giwa-io/core';

describe('parseSignature', () => {
  // ── Shorthand signatures (no keyword prefix) ──────────────────────

  describe('shorthand signatures', () => {
    it('should parse "balanceOf(address)" to a valid ABI function item', () => {
      const abi = parseSignature('balanceOf(address)');
      expect(abi).toHaveLength(1);
      expect(abi[0]).toMatchObject({
        type: 'function',
        name: 'balanceOf',
        inputs: [{ type: 'address' }],
      });
    });

    it('should parse "transfer(address,uint256)" with correct inputs', () => {
      const abi = parseSignature('transfer(address,uint256)');
      expect(abi).toHaveLength(1);
      expect(abi[0]).toMatchObject({
        type: 'function',
        name: 'transfer',
        inputs: [{ type: 'address' }, { type: 'uint256' }],
      });
    });
  });

  // ── Full-form signatures ──────────────────────────────────────────

  describe('full-form signatures', () => {
    it('should parse "function balanceOf(address) view returns (uint256)" with outputs and stateMutability', () => {
      const abi = parseSignature('function balanceOf(address) view returns (uint256)');
      expect(abi).toHaveLength(1);
      expect(abi[0]).toMatchObject({
        type: 'function',
        name: 'balanceOf',
        stateMutability: 'view',
        outputs: [{ type: 'uint256' }],
      });
    });

    it('should parse "function deposit() payable" and preserve payable mutability', () => {
      const abi = parseSignature('function deposit() payable');
      expect(abi).toHaveLength(1);
      expect(abi[0]).toMatchObject({
        type: 'function',
        name: 'deposit',
        stateMutability: 'payable',
        inputs: [],
      });
    });
  });

  // ── Event signature ───────────────────────────────────────────────

  describe('event signatures', () => {
    it('should handle "event Transfer(address,address,uint256)" without prepending function keyword', () => {
      const abi = parseSignature('event Transfer(address,address,uint256)');
      expect(abi).toHaveLength(1);
      expect(abi[0]).toMatchObject({
        type: 'event',
        name: 'Transfer',
        inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }],
      });
    });
  });

  // ── Invalid inputs ────────────────────────────────────────────────

  describe('invalid inputs', () => {
    it('should throw GIWAError CONTRACT_INVALID_SIGNATURE for empty string', () => {
      expect(() => parseSignature('')).toThrow(GIWAError);
      try {
        parseSignature('');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_INVALID_SIGNATURE);
      }
    });

    it('should throw GIWAError CONTRACT_INVALID_SIGNATURE for "not a signature"', () => {
      expect(() => parseSignature('not a signature')).toThrow(GIWAError);
      try {
        parseSignature('not a signature');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_INVALID_SIGNATURE);
      }
    });

    it('should throw GIWAError CONTRACT_INVALID_SIGNATURE for "(invalid)"', () => {
      expect(() => parseSignature('(invalid)')).toThrow(GIWAError);
      try {
        parseSignature('(invalid)');
      } catch (error) {
        expect(error).toBeInstanceOf(GIWAError);
        expect((error as GIWAError).code).toBe(GIWAErrorCode.CONTRACT_INVALID_SIGNATURE);
      }
    });
  });
});
