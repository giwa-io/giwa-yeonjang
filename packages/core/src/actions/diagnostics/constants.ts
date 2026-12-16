/**
 * Solidity panic code to human-readable message mapping.
 *
 * @see https://docs.soliditylang.org/en/latest/control-structures.html#panic-via-assert-and-error-via-require
 */
export const PANIC_CODE_MESSAGES: Record<number, string> = {
  0x00: 'Generic compiler panic',
  0x01: 'Assertion failed',
  0x11: 'Arithmetic overflow or underflow',
  0x12: 'Division or modulo by zero',
  0x21: 'Invalid enum conversion',
  0x22: 'Invalid storage access',
  0x31: 'Pop on empty array',
  0x32: 'Array index out of bounds',
  0x41: 'Too much memory allocated',
  0x51: 'Called zero-initialized function pointer',
};

/**
 * Well-known custom error names to actionable suggestion mapping.
 *
 * Covers OpenZeppelin 5.x standard errors and common DeFi patterns.
 */
export const WELL_KNOWN_ERROR_SUGGESTIONS: Record<string, string> = {
  InsufficientAllowance:
    'Call approve() on the token contract first to grant sufficient allowance.',
  InsufficientBalance:
    'The account does not have enough tokens. Fund the account or reduce the amount.',
  OwnableUnauthorizedAccount:
    'Only the contract owner can call this function. Use the owner account.',
  ERC20InsufficientAllowance:
    'Call approve() on the token contract first to grant sufficient allowance.',
  ERC20InsufficientBalance:
    'The account does not have enough tokens. Fund the account or reduce the amount.',
  AccessControlUnauthorizedAccount:
    'The caller lacks the required role. Grant the role via grantRole().',
  EnforcedPause:
    'The contract is paused. Wait for it to be unpaused or call unpause().',
};

/**
 * Per-transaction gas limit cap (EIP-7825), active on GIWA since Upgrade 19
 * (Karst, Osaka EVM): the gas limit of a single transaction is capped at 16,777,216.
 * Deposit transactions are exempt.
 */
export const MAX_TX_GAS_LIMIT = 16_777_216n;

/**
 * Chains where {@link MAX_TX_GAS_LIMIT} is known to be in force (GIWA Sepolia).
 * On any other chain the advice for a retry does not assume a cap.
 */
export const GAS_CAP_CHAIN_IDS: ReadonlySet<number> = new Set([91342]);
