import {
  FreshSchema,
  InviteCheckSchema,
  JoinPeekSchema,
  JoinSchema,
  PasskeyOptionsSchema,
  PasskeyVerifySchema,
  PasswordChangedSchema,
  PushSubscriptionSchema,
  PwnedRangeSchema,
  RecoverySchema,
  ResetSchema,
  SigninSchema,
  SignupSchema,
  SYNC_LIMITS,
} from '@pitchkin/engine';
import {
  fresh,
  passwordChanged,
  pwnedRange,
  requestReset,
  signIn,
  signOut,
  signUp,
} from './handlers/auth';
import { bootstrap, BootstrapQuery } from './handlers/bootstrap';
import { health } from './handlers/health';
import { history, HistoryQuery } from './handlers/history';
import { checkInviteLink } from './handlers/invites';
import { join, peek } from './handlers/join';
import { passkeyOptions, verifyPasskey } from './handlers/passkeys';
import { subscribe, unsubscribe } from './handlers/push';
import { recover } from './handlers/recovery';
import { sync } from './handlers/sync';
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
  defineRoute({
    method: 'POST',
    path: '/api/sync',
    auth: 'device',
    body: { cap: SYNC_LIMITS.bodyBytes, type: 'json' },
    limits: [],
    // The handler checks the body itself, once it knows that the body is not too much work to check.
    schema: null,
    handler: sync,
  }),

  // Loading a group.
  defineRoute({
    method: 'GET',
    path: '/api/groups/:group/bootstrap',
    auth: 'member',
    body: null,
    limits: ['bootstrap'],
    schema: () => BootstrapQuery,
    handler: bootstrap,
  }),
  defineRoute({
    method: 'GET',
    path: '/api/groups/:group/history',
    auth: 'member',
    body: null,
    limits: ['history'],
    schema: () => HistoryQuery,
    handler: history,
  }),

  // Joining a group by its link, the one way in for people without an account.
  defineRoute({
    method: 'POST',
    path: '/api/join/peek',
    auth: 'none',
    body: SMALL,
    prefilter: 'join',
    limits: [],
    schema: () => JoinPeekSchema,
    handler: peek,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/join',
    auth: 'none',
    body: SMALL,
    prefilter: 'join',
    limits: ['join', 'rejoin', 'join_fail'],
    schema: () => JoinSchema,
    handler: join,
  }),

  // Signing in and out.
  defineRoute({
    method: 'POST',
    path: '/api/auth/signin',
    auth: 'none',
    body: SMALL,
    prefilter: 'signin',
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
    limits: ['reset', 'reset_all', 'reset_other'],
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
    limits: ['invite_fail'],
    schema: () => PasskeyOptionsSchema,
    handler: passkeyOptions,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/auth/passkey/verify',
    auth: 'none',
    body: SMALL,
    prefilter: 'passkey',
    limits: ['invite_fail', 'passkey'],
    schema: () => PasskeyVerifySchema,
    handler: verifyPasskey,
  }),

  // New accounts, and the way back in without a password or a passkey.
  defineRoute({
    method: 'POST',
    path: '/api/invites/check',
    auth: 'none',
    body: SMALL,
    prefilter: 'invite',
    limits: ['invite_fail'],
    schema: () => InviteCheckSchema,
    handler: checkInviteLink,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/auth/signup',
    auth: 'none',
    body: SMALL,
    prefilter: 'signup',
    limits: ['invite_fail'],
    schema: () => SignupSchema,
    handler: signUp,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/auth/recovery',
    auth: 'none',
    body: SMALL,
    prefilter: 'recovery',
    limits: ['recovery_fail'],
    schema: () => RecoverySchema,
    handler: recover,
  }),

  // Where a phone takes push messages.
  defineRoute({
    method: 'PUT',
    path: '/api/push/subscription',
    auth: 'device',
    body: SMALL,
    limits: ['push_sub'],
    schema: () => PushSubscriptionSchema,
    handler: subscribe,
  }),
  defineRoute({
    method: 'DELETE',
    path: '/api/push/subscription',
    auth: 'device',
    body: null,
    limits: [],
    schema: null,
    handler: unsubscribe,
  }),
];
