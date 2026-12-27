// @giwa-io/core — GIWA Chain Toolkit Core SDK

// Errors
export { GIWAError } from './errors/giwa-error';
export { GIWAErrorCode } from './errors/types';
export type { GIWAErrorOptions } from './errors/types';

// Account
export { createLocalAccount } from './account/local';
export { toGIWASmartAccount, encodeOwner } from './account/smart';
export {
  createPasskeyCredential,
  toPasskeyAccount,
  credentialToOwner,
} from './account/passkey';
export { giwaSmartAccountAbi, giwaSmartAccountFactoryAbi } from './account/abi';
export type {
  CreateLocalAccountParams,
  ToGIWASmartAccountParams,
  GIWAOwner,
  GIWAAccount,
  AccountInfo,
} from './account/types';
export type {
  CreatePasskeyCredentialParams,
  ToPasskeyAccountParams,
} from './account/passkey';

// Client
export { createGIWAClient } from './client/create';
export { isEOAClient } from './client/types';
export type {
  CreateGIWAClientParams,
  GIWAClient,
  GIWAReadClient,
  CreateGIWABundlerClientParams,
  GIWASendTransactionParams,
} from './client/types';

// Transfer actions
export { transferEth, transferErc20 } from './actions/transfer';
export type {
  TransferEthParams,
  TransferErc20Params,
  TransferResult,
} from './actions/transfer';

export { createGIWABundlerClient, sendTransaction } from './client/bundler';

// Balance actions
export { getBalance, getTokenBalance } from './actions/balance';
export type {
  GetBalanceParams,
  BalanceResult,
  GetTokenBalanceParams,
  TokenBalanceResult,
} from './actions/balance';

// Token actions
export { getTokenInfo, searchTokens } from './actions/token';
export type {
  GetTokenInfoParams,
  TokenInfo,
  SearchTokensParams,
  TokenSearchResult,
} from './actions/token';

// Transaction actions
export { getTransaction, getReceiptInclusion } from './actions/transaction';
export type {
  GetTransactionParams,
  TransactionInfo,
  TransactionStatus,
  TransactionInclusion,
  DecodedCall,
  DecodedCallInput,
  DecodedLog,
  RawLog,
} from './actions/transaction';

// Contract actions
export { readContract, writeContract } from './actions/contract';
export type {
  ReadContractParams,
  WriteContractParams,
  ContractWriteResult,
} from './actions/contract';

// ABI actions
export { resolveABI } from './actions/abi';
export type { ResolveABIOptions } from './actions/abi';

// Diagnostics actions
export { diagnoseTransaction } from './actions/diagnostics';
export type {
  DiagnosedTransaction,
  DiagnosisResult,
  DiagnoseTransactionParams,
  GasAnalysis,
  TraceCall,
  TraceUnavailableReason,
  FailureType,
  DecodedError,
} from './actions/diagnostics';

// Agent Funding actions
export { fundAgent, getPolicy, getRemainingBudget } from './actions/agent-funding';
export type {
  FundAgentParams,
  FundAgentResult,
  FundingPolicy,
  GetPolicyParams,
  RemainingBudget,
} from './actions/agent-funding';

// Dojang (Attestation) actions
export {
  isVerifiedAddress,
  getVerifiedAddressAttestationUid,
  getVerifiedBalance,
  isVerifiedCode,
  listAttestations,
  getBalanceAttestationKey,
  getAttestation,
  listDojangAttesters,
  attestVerifiedAddress,
  attestVerifiedBalance,
  attestVerifiedCode,
  revokeVerifiedAddress,
  toCoinType,
  toTicker,
  computeCodeHash,
  canonicalizeDomain,
  DOJANG_ATTESTER_IDS,
  DOJANG_ATTESTER_NAMES,
  dojangAttesterName,
  PREDEPLOYS,
  KNOWN_ATTESTERS,
  dojangScrollAbi,
  attestationIndexerAbi,
  easAbi,
  schemaBookAbi,
  dojangAttesterBookAbi,
} from './actions/dojang';
export type {
  IsVerifiedAddressParams,
  GetVerifiedAddressUidParams,
  GetVerifiedBalanceParams,
  IsVerifiedCodeParams,
  ListAttestationsParams,
  GetAttestationParams,
  Attestation,
  AttestVerifiedAddressParams,
  AttestVerifiedBalanceParams,
  AttestVerifiedCodeParams,
  RevokeVerifiedAddressParams,
  AttestResult,
  DojangType,
  DojangAttesterInfo,
} from './actions/dojang';

// Utilities
export { parseSignature } from './utils/parse-signature';

// Resources
export { getExplorerApiUrl } from './resources';
export { getDojangAddresses } from './resources';
export type { DojangAddresses } from './resources';
