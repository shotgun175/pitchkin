import {
  FreshSchema,
  PasskeyOptionsSchema,
  PasskeyVerifySchema,
  PasswordChangedSchema,
  PwnedRangeSchema,
  ResetSchema,
  SigninSchema,
} from '@pitchkin/engine';
import { fresh, passwordChanged, pwnedRange, requestReset, signIn, signOut } from './handlers/auth';
import { health } from './handlers/health';
import { passkeyOptions, verifyPasskey } from './handlers/passkeys';
import { defineRoute, type RouteDef } from './route';

/** What a small JSON body may weigh. */
const SMALL = { cap: 16_384, type: 'json' } as const;

/** Every route of the API. */
export const ROUTES: readonly RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/api/health',
    auth: 'none',
    body: null,
    limits: [],
    schema: null,
    handler: health,
  }),

  // Signing in and out.
  defineRoute({
    method: 'POST',
    path: '/api/auth/signin',
    auth: 'none',
    body: SMALL,
    limits: ['signin'],
    schema: () => SigninSchema,
    handler: signIn,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/auth/fresh',
    auth: 'account',
    body: SMALL,
    limits: ['fresh'],
    schema: () => FreshSchema,
    handler: fresh,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/auth/password-changed',
    auth: 'fresh',
    body: SMALL,
    limits: ['fresh'],
    schema: () => PasswordChangedSchema,
    handler: passwordChanged,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/auth/reset',
    auth: 'none',
    body: SMALL,
    prefilter: 'reset',
    limits: ['reset', 'reset_all'],
    schema: () => ResetSchema,
    handler: requestReset,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/auth/signout',
    auth: 'device',
    body: null,
    limits: [],
    schema: null,
    handler: signOut,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/auth/pwned-range',
    auth: 'none',
    body: SMALL,
    prefilter: 'pwned',
    limits: ['pwned', 'pwned_all'],
    schema: () => PwnedRangeSchema,
    handler: pwnedRange,
  }),

  // Passkeys. The purpose of a ceremony says what session it needs, so the handler checks that.
  defineRoute({
    method: 'POST',
    path: '/api/auth/passkey/options',
    auth: 'none',
    body: SMALL,
    prefilter: 'passkey',
    limits: [],
    schema: () => PasskeyOptionsSchema,
    handler: passkeyOptions,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/auth/passkey/verify',
    auth: 'none',
    body: SMALL,
    prefilter: 'passkey',
    limits: [],
    schema: () => PasskeyVerifySchema,
    handler: verifyPasskey,
  }),
];
