import type { Address, Client, Hex, Transport, Chain } from 'viem';
import {
  encodeFunctionData,
  decodeFunctionData,
  encodeAbiParameters,
  parseAbiParameters,
  hashMessage,
  hashTypedData,
} from 'viem';
import { readContract } from 'viem/actions';
import {
  toSmartAccount,
  entryPoint09Abi,
  entryPoint09Address,
  toPackedUserOperation,
} from 'viem/account-abstraction';
import type {
  SmartAccount,
  SmartAccountImplementation,
  UserOperation,
} from 'viem/account-abstraction';

import { GIWAError } from '../errors/giwa-error';
import { GIWAErrorCode } from '../errors/types';
import { giwaSmartAccountAbi, giwaSmartAccountFactoryAbi } from './abi';
import type { GIWAOwner, ToGIWASmartAccountParams } from './types';

/**
 * Encode a GIWAOwner into the bytes format expected by the contract.
 *
 * - Address owner: abi.encode(address) -> 32 bytes
 * - PublicKey owner: abi.encode(x, y) -> 64 bytes
 */
export function encodeOwner(owner: GIWAOwner): Hex {
  if (owner.type === 'address') {
    return encodeAbiParameters(parseAbiParameters('address'), [owner.address]);
  }
  return encodeAbiParameters(parseAbiParameters('bytes32, bytes32'), [
    owner.x,
    owner.y,
  ]);
}

/**
 * Wrap raw signature bytes into the SignatureWrapper format
 * expected by the GIWASmartAccount contract:
 * `abi.encode(SignatureWrapper({ ownerIndex, signatureData }))`
 */
function wrapSignature(ownerIndex: number, signatureData: Hex): Hex {
  return encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { name: 'ownerIndex', type: 'uint256' },
          { name: 'signatureData', type: 'bytes' },
        ],
      },
    ],
    [{ ownerIndex: BigInt(ownerIndex), signatureData }],
  );
}

/**
 * Encode a WebAuthn signature + metadata into the ABI-encoded WebAuthnAuth struct
 * expected by the GIWA contract's validateUserOp.
 */
function toWebAuthnSignature({
  signature,
  webauthn,
}: {
  signature: Hex;
  webauthn: {
    authenticatorData: Hex;
    clientDataJSON: string;
    challengeIndex?: number;
    typeIndex?: number;
  };
}): Hex {
  // P-256 curve order
  const P256_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551n;

  // Extract r, s from compact P-256 signature (r(32) || s(32), possibly + 1 byte yParity)
  const r = `0x${signature.slice(2, 66)}` as Hex;
  let sVal = BigInt(`0x${signature.slice(66, 130)}`);

  // Normalize s to lower half of curve order (required by solady's WebAuthn.verify)
  if (sVal > P256_N / 2n) {
    sVal = P256_N - sVal;
  }
  const s = `0x${sVal.toString(16).padStart(64, '0')}` as Hex;

  return encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { name: 'authenticatorData', type: 'bytes' },
          { name: 'clientDataJSON', type: 'string' },
          { name: 'challengeIndex', type: 'uint256' },
          { name: 'typeIndex', type: 'uint256' },
          { name: 'r', type: 'bytes32' },
          { name: 's', type: 'bytes32' },
        ],
      },
    ],
    [
      {
        authenticatorData: webauthn.authenticatorData,
        clientDataJSON: webauthn.clientDataJSON,
        challengeIndex: BigInt(webauthn.challengeIndex ?? 0),
        typeIndex: BigInt(webauthn.typeIndex ?? 0),
        r,
        s,
      },
    ],
  );
}

/**
 * Create a GIWA Smart Account (ERC-4337) using viem's `toSmartAccount`.
 *
 * The account is compatible with EntryPoint v0.9 and the GIWASmartAccount contract,
 * which supports both EOA (ECDSA) and WebAuthn (P-256) owners.
 *
 * @example
 * ```ts
 * import { createPublicClient, http } from 'viem';
 * import { giwaSepolia } from 'viem/chains';
 * import { toGIWASmartAccount, createLocalAccount } from '@giwa-io/core';
 *
 * const client = createPublicClient({ chain: giwaSepolia, transport: http() });
 * const eoaSigner = createLocalAccount({ privateKey: '0x...' });
 * const smartAccount = await toGIWASmartAccount({
 *   client,
 *   owners: [{ type: 'address', address: eoaSigner.address }],
 *   signer: eoaSigner,
 *   factoryAddress: '0x...',
 * });
 * ```
 */
export async function toGIWASmartAccount(
  params: ToGIWASmartAccountParams,
): Promise<SmartAccount> {
  const {
    client,
    owners,
    factoryAddress,
    signer,
    salt = 0n,
    ownerIndex = 0,
  } = params;

  if (!client) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_MISSING_CLIENT,
      message: 'A viem client is required to create a GIWA Smart Account.',
    });
  }

  if (!owners || owners.length === 0) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_MISSING_OWNERS,
      message: 'At least one owner is required.',
    });
  }

  for (const owner of owners) {
    if (owner.type === 'address') {
      if (!owner.address) {
        throw new GIWAError({
          code: GIWAErrorCode.AA_INVALID_OWNER,
          message: 'Address owner must have a valid address.',
        });
      }
    } else if (owner.type === 'publicKey') {
      if (!owner.x || !owner.y) {
        throw new GIWAError({
          code: GIWAErrorCode.AA_INVALID_OWNER,
          message: 'PublicKey owner must have both x and y coordinates.',
        });
      }
    }
  }

  if (ownerIndex < 0 || ownerIndex >= owners.length) {
    throw new GIWAError({
      code: GIWAErrorCode.AA_INVALID_OWNER,
      message: `ownerIndex ${ownerIndex} is out of range (owners length: ${owners.length}).`,
    });
  }

  const encodedOwners = owners.map(encodeOwner);
  const isWebAuthnSigner = signer.type === 'webAuthn';

  if (!isWebAuthnSigner && typeof signer.sign !== 'function') {
    throw new GIWAError({
      code: GIWAErrorCode.AA_SIGN_FAILED,
      message: 'secp256k1 signer must support raw-hash signing via the "sign" method.',
    });
  }

  const entryPoint = {
    abi: entryPoint09Abi,
    address: params.entryPointAddress ?? entryPoint09Address,
    version: '0.9' as const,
  };

  // TODO: Remove this cast once viem exposes a wider client type for toSmartAccount.
  // Currently SmartAccountImplementation['client'] requires LocalAccount | JsonRpcAccount
  // on the account field, but we only need read capabilities (Transport + Chain).
  const saClient = client as unknown as SmartAccountImplementation['client'];

  try {
  return await toSmartAccount({
    client: saClient,
    entryPoint,

    async getAddress() {
      if (params.address) return params.address;

      return readContract(client, {
        abi: giwaSmartAccountFactoryAbi,
        address: factoryAddress,
        functionName: 'getAddress',
        args: [encodedOwners, salt],
      });
    },

    async encodeCalls(calls) {
      if (calls.length === 1) {
        return encodeFunctionData({
          abi: giwaSmartAccountAbi,
          functionName: 'execute',
          args: [
            calls[0].to as Address,
            calls[0].value ?? 0n,
            calls[0].data ?? '0x',
          ],
        });
      }
      return encodeFunctionData({
        abi: giwaSmartAccountAbi,
        functionName: 'executeBatch',
        args: [
          calls.map((call) => ({
            target: call.to as Address,
            value: call.value ?? 0n,
            data: call.data ?? ('0x' as Hex),
          })),
        ],
      });
    },

    async decodeCalls(data) {
      const result = decodeFunctionData({
        abi: giwaSmartAccountAbi,
        data,
      });

      if (result.functionName === 'execute') {
        const args = result.args as readonly [Address, bigint, Hex];
        return [{ to: args[0], value: args[1], data: args[2] }];
      }
      // executeBatch
      const batchArgs = result.args as readonly [
        readonly { target: Address; value: bigint; data: Hex }[],
      ];
      return batchArgs[0].map((c) => ({
        to: c.target,
        value: c.value,
        data: c.data,
      }));
    },

    async getFactoryArgs() {
      const factoryData = encodeFunctionData({
        abi: giwaSmartAccountFactoryAbi,
        functionName: 'createAccount',
        args: [encodedOwners, salt],
      });
      return { factory: factoryAddress, factoryData };
    },

    async getStubSignature() {
      if (isWebAuthnSigner) {
        // WebAuthn stub: ABI-encoded WebAuthnAuth struct with dummy values.
        // This must be decodable by the contract's abi.decode(signatureData, (WebAuthnAuth))
        // without reverting, so gas estimation succeeds.
        const stubWebAuthnAuth =
          '0x000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000c0000000000000000000000000000000000000000000000000000000000000012000000000000000000000000000000000000000000000000000000000000000170000000000000000000000000000000000000000000000000000000000000001949fc7c88032b9fcb5f6efc7a7b8c63668eae9871b765e23123bb473ff57aa831a7c0d9276168ebcc29f2875a0239cffdf2a9cd1c2007c5c77c071db9264df1d000000000000000000000000000000000000000000000000000000000000002549960de5880e8c687434170f6476605b8fe4aeb9a28632c7995cf3ba831d97630500000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008a7b2274797065223a22776562617574686e2e676574222c226368616c6c656e6765223a2273496a396e6164474850596759334b7156384f7a4a666c726275504b474f716d59576f4d57516869467773222c226f726967696e223a2268747470733a2f2f7369676e2e636f696e626173652e636f6d222c2263726f73734f726967696e223a66616c73657d00000000000000000000000000000000000000000000' as Hex;
        return wrapSignature(ownerIndex, stubWebAuthnAuth);
      }
      return wrapSignature(
        ownerIndex,
        '0xfffffffffffffffffffffffffffffff0000000000000000000000000000000007aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1c',
      );
    },

    async signMessage({ message }) {
      if (isWebAuthnSigner) {
        const { signature, webauthn } = await signer.sign({
          hash: hashMessage(message),
        });
        return wrapSignature(ownerIndex, toWebAuthnSignature({ signature, webauthn }));
      }
      const signature = await signer.signMessage({ message });
      return wrapSignature(ownerIndex, signature);
    },

    async signTypedData(typedData) {
      if (isWebAuthnSigner) {
        const { signature, webauthn } = await signer.sign({
          hash: hashTypedData(typedData),
        });
        return wrapSignature(ownerIndex, toWebAuthnSignature({ signature, webauthn }));
      }
      const signature = await signer.signTypedData(typedData);
      return wrapSignature(ownerIndex, signature);
    },

    async signUserOperation(parameters) {
      const { chainId: _chainId, ...userOperation } = parameters;

      const address = await this.getAddress();

      // Pack the UserOp using viem's standard packing, then query the on-chain
      // EntryPoint for the canonical hash.  This avoids any mismatch between
      // viem's local EIP-712 hash and what the EP actually computes.
      const packed = toPackedUserOperation({
        ...userOperation,
        sender: address,
      } as UserOperation);

      const packedGetUserOpHashAbi = [
        {
          inputs: [
            {
              components: [
                { name: 'sender', type: 'address' },
                { name: 'nonce', type: 'uint256' },
                { name: 'initCode', type: 'bytes' },
                { name: 'callData', type: 'bytes' },
                { name: 'accountGasLimits', type: 'bytes32' },
                { name: 'preVerificationGas', type: 'uint256' },
                { name: 'gasFees', type: 'bytes32' },
                { name: 'paymasterAndData', type: 'bytes' },
                { name: 'signature', type: 'bytes' },
              ],
              name: 'userOp',
              type: 'tuple',
            },
          ],
          name: 'getUserOpHash',
          outputs: [{ name: '', type: 'bytes32' }],
          stateMutability: 'view',
          type: 'function',
        },
      ] as const;

      const userOpHash = await readContract(client, {
        abi: packedGetUserOpHashAbi,
        address: entryPoint.address,
        functionName: 'getUserOpHash',
        args: [
          {
            sender: packed.sender,
            nonce: packed.nonce,
            initCode: packed.initCode as Hex,
            callData: packed.callData as Hex,
            accountGasLimits: packed.accountGasLimits as Hex,
            preVerificationGas: packed.preVerificationGas,
            gasFees: packed.gasFees as Hex,
            paymasterAndData: packed.paymasterAndData as Hex,
            signature: packed.signature as Hex,
          },
        ],
      });

      if (isWebAuthnSigner) {
        const { signature, webauthn } = await signer.sign({ hash: userOpHash });
        const wrappedSig = toWebAuthnSignature({ signature, webauthn });
        return wrapSignature(ownerIndex, wrappedSig);
      }

      // secp256k1 signer: sign the raw userOpHash without EIP-191 prefix.
      // The contract does ECDSA.tryRecover(userOpHash, sig) directly.
      // signer.sign is validated at account creation;
      const signature = await signer.sign!({ hash: userOpHash });
      return wrapSignature(ownerIndex, signature);
    },

    userOperation: isWebAuthnSigner
      ? {
          async estimateGas(userOperation: { verificationGasLimit?: bigint }) {
            return {
              verificationGasLimit: BigInt(
                Math.max(
                  Number(userOperation.verificationGasLimit ?? 0n),
                  800_000,
                ),
              ),
            };
          },
        }
      : undefined,
  });
  } catch (error) {
    if (error instanceof GIWAError) throw error;
    throw new GIWAError({
      code: GIWAErrorCode.AA_ACCOUNT_CREATION_FAILED,
      message: 'Failed to create GIWA Smart Account.',
      cause: error instanceof Error ? error : undefined,
    });
  }
}
