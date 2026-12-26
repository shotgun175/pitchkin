import type { MessageKey } from '../i18n/index.svelte';
import type { Refusal, Trouble } from './api';
import type { FirebaseCode } from './firebase';

/** What the phone finds out by itself. */
export type PhoneCode =
  // A password or an email that nobody can sign up with.
  | 'short'
  | 'long'
  | 'breached'
  | 'bad_email'
  // A field that somebody left empty.
  | 'no_email'
  | 'no_password'
  | 'no_code'
  // The steps of a sign-up with a password.
  | 'unconfirmed'
  | 'may_exist'
  | 'passkey_only'
  | 'bound'
  | 'over'
  // Passkeys.
  | 'already'
  | 'unsupported'
  | 'owner_unsupported'
  | 'signed_out_now'
  | 'sent_now'
  // A request that may have done its work, though its answer was lost.
  | 'signin_unsure'
  | 'recovery_unsure'
  | 'signup_unsure'
  | 'password_unsure'
  | 'add_unsure'
  // Recovery codes that nobody saw, by the way the person came in.
  | 'codes_unseen_passkey'
  | 'codes_unseen_password';
/** Everything that has a text here. */
export type AuthCode = Trouble | FirebaseCode | PhoneCode;
/** A text and what goes into it, for `problemText`. Neither ever holds what a person typed. */
export type Problem = { key: MessageKey; args: { unit: 'minutes' | 'hours' | 'other'; n: number } };

/** The text of each code; the type says that none is missing. */
// i18n-lint key: problemOf gives every text the wait, and errors.test.ts writes each of them out
const TEXTS: Record<AuthCode, MessageKey> = {
  invalid: 'auth.error.broken',
  signed_out: 'auth.error.signed_out',
  device_revoked: 'auth.error.signed_out',
  token_invalid: 'auth.error.token_invalid',
  passkey_invalid: 'auth.error.passkey_invalid',
  code_invalid: 'auth.error.code_invalid',
  challenge_invalid: 'auth.error.challenge_invalid',
  bad_origin: 'auth.error.broken',
  forbidden: 'auth.error.forbidden',
  fresh_signin_required: 'auth.error.fresh_signin',
  no_account: 'auth.error.no_account',
  account_deactivated: 'auth.error.deactivated',
  not_found: 'auth.error.broken',
  invite_invalid: 'auth.error.invite_invalid',
  conflict: 'auth.signup.may_exist',
  busy: 'auth.error.again',
  already_signed_in: 'auth.error.signed_in',
  too_large: 'auth.error.broken',
  too_heavy: 'auth.error.broken',
  bad_type: 'auth.error.broken',
  misdirected: 'auth.error.broken',
  rejected: 'auth.error.rejected',
  name_invalid: 'auth.error.name_invalid',
  rate_limited: 'auth.error.too_many',
  daily_cap: 'auth.error.too_many',
  group_daily_cap: 'auth.error.too_many',
  reset_busy: 'auth.error.reset_busy',
  internal: 'auth.error.broken',
  maintenance: 'auth.error.closed',
  misconfigured: 'auth.error.broken',
  upstream_unavailable: 'auth.error.again',
  quota_exhausted: 'auth.error.closed',

  offline: 'auth.error.offline',
  blocked: 'auth.error.closed',
  ended: 'auth.error.signed_out',
  signing_out: 'auth.error.signing_out',
  signed_out_now: 'auth.signin.signed_out_now',
  sent_now: 'auth.signin.sent_now',

  email_exists: 'auth.signup.email_exists',
  wrong_login: 'auth.error.wrong_login',
  weak_password: 'auth.password.short',
  too_many: 'auth.error.too_many',
  mail_paused: 'auth.signup.mail_paused',
  disabled: 'auth.error.deactivated',
  login_gone: 'auth.error.login_gone',
  firebase_off: 'auth.error.no_passwords',
  firebase_offline: 'auth.error.offline',
  firebase_other: 'auth.error.broken',

  short: 'auth.password.short',
  long: 'auth.password.long',
  breached: 'auth.password.breached',
  bad_email: 'auth.signup.bad_email',
  no_email: 'auth.error.no_email',
  no_password: 'auth.error.no_password',
  no_code: 'auth.error.no_code',
  unconfirmed: 'auth.signup.unconfirmed',
  may_exist: 'auth.signup.may_exist',
  passkey_only: 'auth.signup.passkey_only',
  bound: 'auth.signup.bound',
  over: 'auth.signup.over',
  already: 'auth.passkey.already',
  unsupported: 'auth.passkey.unsupported',
  owner_unsupported: 'auth.passkey.owner_unsupported',
  signin_unsure: 'auth.signin.unsure',
  recovery_unsure: 'auth.signin.recovery_unsure',
  signup_unsure: 'auth.signup.unsure',
  password_unsure: 'auth.signup.password_unsure',
  add_unsure: 'auth.passkey.unsure',
  codes_unseen_passkey: 'auth.codes.unseen_passkey',
  codes_unseen_password: 'auth.codes.unseen_password',
};

/** Gives the key of the text for a code. */
export const errorKey = (code: AuthCode): MessageKey => TEXTS[code];

/** Says a wait in seconds in the unit a person would, and never less than there is to wait. */
function waitOf(seconds: number | null): Problem['args'] {
  if (seconds === null) return { unit: 'other', n: 0 };
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes > 60
    ? { unit: 'hours', n: Math.ceil(seconds / 3_600) }
    : { unit: 'minutes', n: minutes };
}

/**
 * Gives the text for a code.
 *
 * @param code The code.
 * @param retryAfter How long to wait, in seconds, when the server said so.
 * @returns The key and what goes into the text.
 */
export const problemOf = (code: AuthCode, retryAfter: number | null = null): Problem => ({
  key: errorKey(code),
  args: waitOf(retryAfter),
});

/** Gives the text for a refusal of our own API. */
export const problemIn = ({
  code,
  retryAfter,
  reason,
}: Pick<Refusal, 'code' | 'retryAfter' | 'reason'>): Problem =>
  problemOf(code === 'rejected' && reason === 'kind_not_supported' ? 'bound' : code, retryAfter);
