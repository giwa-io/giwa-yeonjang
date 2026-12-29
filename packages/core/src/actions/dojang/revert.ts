import { BaseError, ContractFunctionRevertedError } from 'viem';

import { causeChain } from '../../errors/cause-chain';

/**
 * Turn a DojangScroll revert into a sentence a caller can act on.
 *
 * viem decodes custom errors into `ContractFunctionRevertedError.data`, but its
 * `shortMessage` only says the function "reverted" — the error name and
 * arguments sit in `metaMessages`, which this package never surfaces (the full
 * message embeds the RPC URL). Without this, `getVerifiedBalance` failed with
 * the same "reverted" text whether the balance was missing, the root was
 * missing, or the root came from a different attester.
 *
 * @param zeroUid What a `ZeroUid()` means where the caller made the call: it has
 *   no arguments, and in a balance check it can come from the referenced root as
 *   well as the balance attestation — so only the caller can say how far it goes.
 * @returns A message for a known DojangScroll error, or null if `error` is not one.
 */
export function describeDojangRevert(
  error: unknown,
  { zeroUid = 'An attestation this lookup needs does not exist (zero UID).' }: { zeroUid?: string } = {},
): string | null {
  if (!(error instanceof BaseError)) return null;
  const reverted = causeChain(error).find((e) => e instanceof ContractFunctionRevertedError);
  if (!reverted?.data) return null;

  const args = (reverted.data.args ?? []) as readonly unknown[];
  const arg = (i: number) => String(args[i]);

  switch (reverted.data.errorName) {
    case 'NotVerifiedAddress':
      return `${arg(0)} has no verified-address Dojang.`;
    case 'NotVerifiedBalance':
      return `No verified balance for ${arg(0)} (coinType ${arg(1)}, snapshot ${arg(2)}).`;
    case 'BalanceRootNotFound':
      return `No balance root for coinType ${arg(0)} at snapshot ${arg(1)}.`;
    case 'MismatchRootAttester':
      return `The balance root was attested by ${arg(0)}, not by the requested attester ` +
        `(${arg(1)}). Check the attester ID.`;
    case 'ZeroUid':
      return zeroUid;
    case 'ExpiredAttestation':
      return `Attestation ${arg(0)} expired (expiration time ${arg(1)}).`;
    case 'RevokedAttestation':
      return `Attestation ${arg(0)} was revoked (revocation time ${arg(1)}).`;
    case 'MisMatchRecipient':
      return `The attestation is for ${arg(0)}, not ${arg(1)}.`;
    case 'MisMatchSchema':
      return `The attestation has schema ${arg(0)}, not the expected ${arg(1)}.`;
    default:
      return null;
  }
}
