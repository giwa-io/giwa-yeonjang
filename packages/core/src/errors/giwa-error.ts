import type { GIWAErrorCode, GIWAErrorOptions } from './types';

/**
 * Structured error class for all GIWA SDK errors.
 *
 * Every error thrown by @giwa-io/core MUST be a GIWAError or its subclass.
 * Provides a domain-prefixed code, human-readable message, and optional details.
 */
export class GIWAError extends Error {
  readonly code: GIWAErrorCode;
  readonly details?: unknown;

  constructor(options: GIWAErrorOptions) {
    super(options.message, { cause: options.cause });
    this.name = 'GIWAError';
    this.code = options.code;
    this.details = options.details;
  }

  /**
   * Serialise to a plain object (useful for JSON output and logging).
   */
  toJSON(): { code: GIWAErrorCode; message: string; details?: unknown } {
    return {
      code: this.code,
      message: this.message,
      ...(this.details !== undefined && { details: this.details }),
    };
  }
}
