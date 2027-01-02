import { decodeJwt, decodeProtectedHeader, type JWTPayload } from 'jose';
import type { Config } from '../env';
import { isPinned } from '../mw/envpin';

/**
 * Says whether these settings are those of a computer where the app is developed: the environment is
 * dev, the ledger was found to say so too, and the project is one that Google does not run. Every use
 * also stands behind __DEV_AUTH_EMULATOR__, which takes this file out of any other build.
 */
export function usesEmulator(config: Config): boolean {
  return (
    config.environment === 'dev' && isPinned(config) && config.firebaseProjectId.startsWith('demo-')
  );
}

/** Where the emulator answers in the place of Google's Identity Toolkit, and a key it does not check. */
export const EMULATOR_API = {
  base: 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:',
  key: 'local',
};

/** The claims of a token as the emulator makes it, which nobody signed; null for any other token. */
export function unsignedClaims(token: string): JWTPayload | null {
  return decodeProtectedHeader(token).alg === 'none' && token.endsWith('.')
    ? decodeJwt(token)
    : null;
}
