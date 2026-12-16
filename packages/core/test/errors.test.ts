import { describe, it, expect } from 'vitest';

import { GIWAError, GIWAErrorCode } from '@giwa-io/core';

describe('GIWAError', () => {
  it('should create an error with code and message', () => {
    const error = new GIWAError({
      code: GIWAErrorCode.ACCOUNT_INVALID_PRIVATE_KEY,
      message: 'Invalid key',
    });

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(GIWAError);
    expect(error.name).toBe('GIWAError');
    expect(error.code).toBe('ACCOUNT_INVALID_PRIVATE_KEY');
    expect(error.message).toBe('Invalid key');
    expect(error.details).toBeUndefined();
  });

  it('should include optional details', () => {
    const error = new GIWAError({
      code: GIWAErrorCode.TRANSFER_FAILED,
      message: 'Transfer failed',
      details: { txHash: '0xabc' },
    });

    expect(error.details).toEqual({ txHash: '0xabc' });
  });

  it('should include optional cause', () => {
    const cause = new Error('underlying error');
    const error = new GIWAError({
      code: GIWAErrorCode.CLIENT_CREATION_FAILED,
      message: 'Client creation failed',
      cause,
    });

    expect(error.cause).toBe(cause);
  });

  describe('toJSON', () => {
    it('should serialise to { code, message } without details', () => {
      const error = new GIWAError({
        code: GIWAErrorCode.TX_NOT_FOUND,
        message: 'Transaction not found',
      });

      const json = error.toJSON();

      expect(json).toEqual({
        code: 'TX_NOT_FOUND',
        message: 'Transaction not found',
      });
      expect(json).not.toHaveProperty('details');
    });

    it('should include details in JSON when present', () => {
      const error = new GIWAError({
        code: GIWAErrorCode.DIAG_TRACE_FAILED,
        message: 'Trace failed',
        details: { rpcMethod: 'debug_traceTransaction' },
      });

      const json = error.toJSON();

      expect(json).toEqual({
        code: 'DIAG_TRACE_FAILED',
        message: 'Trace failed',
        details: { rpcMethod: 'debug_traceTransaction' },
      });
    });
  });
});

describe('GIWAErrorCode', () => {
  it('should have all expected domain prefixes', () => {
    const codes = Object.keys(GIWAErrorCode);
    const prefixes = ['ACCOUNT_', 'CLIENT_', 'TRANSFER_', 'CONTRACT_', 'TX_', 'DIAG_'];

    for (const prefix of prefixes) {
      const matching = codes.filter((c) => c.startsWith(prefix));
      expect(matching.length).toBeGreaterThan(0);
    }
  });
});
