import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import {
  cose,
  decodeAttestationObject,
  decodeCredentialPublicKey,
} from '@simplewebauthn/server/helpers';
import { parse as uuidBytes } from 'uuid';
import type { Config } from '../env';
import { fromB64url } from './b64';

/** What the options of a new passkey are made from. */
export type RegOptions = {
  challenge: Uint8Array;
  accountId: string;
  /** What the phone lists the passkey under. */
  userName: string;
  /** The passkeys the account has, so that a phone does not add a second one of its own. */
  exclude: string[];
};
/** What the options of a sign-in are made from. */
export type AuthOptions = { challenge: Uint8Array };
/** The answer to a registration, and its challenge as base64url. */
export type VerifyReg = { response: unknown; challenge: string };
/** The answer to a sign-in, its challenge, and the passkey as it is stored. */
export type VerifyAuth = VerifyReg & {
  credential: { id: string; publicKey: Uint8Array; signCount: number };
};
/** A passkey to store; its key is COSE. */
export type NewPasskey = {
  credentialId: string;
  publicKey: Uint8Array;
  alg: number;
  signCount: number;
  transports: string[];
  aaguid: string;
  backedUp: boolean;
};

/** What passkeys need: the options a phone gets, and the check of what it answers. */
export interface Passkeys {
  registration(o: RegOptions): Promise<unknown>;
  authentication(o: AuthOptions): Promise<unknown>;
  /** The new passkey, or null when anything about the answer is wrong. */
  verifyRegistration(o: VerifyReg): Promise<NewPasskey | null>;
  /**
   * The new count of the passkey; 'counter' when the answer is good but its count went back, which a
   * copied passkey does; null when anything else about it is wrong.
   */
  verifyAuthentication(o: VerifyAuth): Promise<{ newCount: number } | 'counter' | null>;
}

/** Ed25519, ES256, and RS256 for Windows Hello. */
const ALGORITHMS = [-8, -7, -257];
/** How long the phone may take, in milliseconds. */
const TIMEOUT_MS = 300_000;

/** Bytes over a buffer of their own, as the library's types ask for them. */
const own = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);

/** Gives what the library found, or null when it threw: its errors quote what the phone sent. */
async function orNull<T>(work: () => Promise<T | null>): Promise<T | null> {
  try {
    return await work();
  } catch {
    return null;
  }
}

/**
 * Says whether an attestation makes no claim about the authenticator: none at all, or only the
 * passkey's own signature. Pitchkin asks for none, and the library would follow the certificates of any
 * other kind.
 */
function claimsNothing(attestationObject: string): boolean {
  const bytes = fromB64url(attestationObject);
  if (bytes === null) return false;
  const attestation = decodeAttestationObject(own(bytes));
  const format = attestation.get('fmt');
  return (
    format === 'none' ||
    (format === 'packed' && attestation.get('attStmt').get('x5c') === undefined)
  );
}

/** How the phone says it can be reached; only plain words are kept. */
const transportsOf = (given: unknown): string[] =>
  (Array.isArray(given) ? given : [])
    .filter((each): each is string => typeof each === 'string' && /^[a-z-]{1,20}$/.test(each))
    .slice(0, 8);

/** Passkeys through SimpleWebAuthn, for the origin and the relying party of the settings. */
export function passkeyLibrary(config: Config): Passkeys {
  const { appOrigin: expectedOrigin, rpId } = config;
  return {
    registration: ({ challenge, accountId, userName, exclude }) =>
      generateRegistrationOptions({
        rpName: 'Pitchkin',
        rpID: rpId,
        userID: own(uuidBytes(accountId)),
        userName,
        userDisplayName: userName,
        challenge: own(challenge),
        attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        supportedAlgorithmIDs: ALGORITHMS,
        excludeCredentials: exclude.map((id) => ({ id })),
        timeout: TIMEOUT_MS,
      }),
    authentication: ({ challenge }) =>
      generateAuthenticationOptions({
        rpID: rpId,
        challenge: own(challenge),
        allowCredentials: [],
        userVerification: 'required',
        timeout: TIMEOUT_MS,
      }),
    verifyRegistration: ({ response, challenge }) =>
      orNull(async () => {
        const answer = response as RegistrationResponseJSON;
        // The library checks no relying party when it is given none.
        if (rpId === '' || !claimsNothing(answer.response.attestationObject)) return null;
        const result = await verifyRegistrationResponse({
          response: answer,
          expectedChallenge: challenge,
          expectedOrigin,
          expectedRPID: rpId,
          requireUserVerification: true,
          supportedAlgorithmIDs: ALGORITHMS,
        });
        if (!result.verified) return null;
        const { credential, aaguid, credentialBackedUp } = result.registrationInfo;
        const alg = decodeCredentialPublicKey(credential.publicKey).get(cose.COSEKEYS.alg);
        if (alg === undefined) return null;
        return {
          credentialId: credential.id,
          publicKey: credential.publicKey,
          alg,
          signCount: credential.counter,
          transports: transportsOf(credential.transports),
          aaguid,
          backedUp: credentialBackedUp,
        };
      }),
    verifyAuthentication: ({ response, challenge, credential }) =>
      orNull(async () => {
        if (rpId === '') return null;
        const { id, publicKey, signCount } = credential;
        const answer = response as AuthenticationResponseJSON;
        const result = await verifyAuthenticationResponse({
          response: answer,
          expectedChallenge: challenge,
          expectedOrigin,
          expectedRPID: rpId,
          requireUserVerification: true,
          // The library throws the same for an old count as for a bad signature, and before it looks at
          // the signature. So it is given no count, and the counts are compared afterwards.
          credential: { id, publicKey: own(publicKey), counter: 0 },
        });
        if (!result.verified) return null;
        const { newCounter: newCount } = result.authenticationInfo;
        return signCount > 0 && newCount <= signCount ? 'counter' : { newCount };
      }),
  };
}
