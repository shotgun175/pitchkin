import { ERROR_STATUS, type ErrorCode } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import english from 'virtual:catalog/en';
import pseudoLanguage from 'virtual:catalog/en-XA';
import { refusal } from '../../../src/lib/auth/api';
import {
  errorKey,
  problemIn,
  problemOf,
  type AuthCode,
  type Problem,
} from '../../../src/lib/auth/errors';
import { format, type Compiled } from '../../../src/lib/i18n/format';

const say = ({ key, args }: Problem, catalog: Record<string, Compiled> = english): string =>
  format(catalog[key] ?? '', args, 'en');

/** Every other code there is; the type of the table sees to it that each has a text. */
const OTHERS: AuthCode[] = [
  ...(['offline', 'blocked', 'signing_out', 'email_exists', 'wrong_login'] as const),
  ...(['weak_password', 'too_many', 'mail_paused', 'disabled', 'login_gone'] as const),
  ...(['firebase_off', 'firebase_offline', 'firebase_other', 'short', 'long'] as const),
  ...(['breached', 'bad_email', 'unconfirmed', 'may_exist', 'over'] as const),
  ...(['passkey_only', 'bound', 'already', 'unsupported', 'owner_unsupported'] as const),
  ...([
    'signin_unsure',
    'password_unsure',
    'recovery_unsure',
    'signed_out_now',
    'sent_now',
    'no_email',
    'no_password',
    'no_code',
  ] as const),
  ...(['signup_unsure', 'add_unsure', 'codes_unseen_passkey', 'codes_unseen_password'] as const),
];
/** The text of every code, so that none is told with the words of another. */
const AGREED: Record<string, string> = {
  invalid:
    'Something went wrong. Try again, and tell the person who runs Pitchkin if it happens again.',
  bad_origin:
    'Something went wrong. Try again, and tell the person who runs Pitchkin if it happens again.',
  not_found:
    'Something went wrong. Try again, and tell the person who runs Pitchkin if it happens again.',
  too_large:
    'Something went wrong. Try again, and tell the person who runs Pitchkin if it happens again.',
  too_heavy:
    'Something went wrong. Try again, and tell the person who runs Pitchkin if it happens again.',
  bad_type:
    'Something went wrong. Try again, and tell the person who runs Pitchkin if it happens again.',
  misdirected:
    'Something went wrong. Try again, and tell the person who runs Pitchkin if it happens again.',
  internal:
    'Something went wrong. Try again, and tell the person who runs Pitchkin if it happens again.',
  misconfigured:
    'Something went wrong. Try again, and tell the person who runs Pitchkin if it happens again.',
  firebase_other:
    'Something went wrong. Try again, and tell the person who runs Pitchkin if it happens again.',
  maintenance: "Pitchkin can't answer right now. Try again later.",
  quota_exhausted: "Pitchkin can't answer right now. Try again later.",
  blocked: "Pitchkin can't answer right now. Try again later.",
  busy: "That didn't go through. Try again in a moment.",
  upstream_unavailable: "That didn't go through. Try again in a moment.",
  offline: "Pitchkin can't be reached. Check your connection, then try again.",
  firebase_offline: "Pitchkin can't be reached. Check your connection, then try again.",
  rate_limited: 'Too many tries. Try again later.',
  daily_cap: 'Too many tries. Try again later.',
  group_daily_cap: 'Too many tries. Try again later.',
  too_many: 'Too many tries. Try again later.',
  signed_out: "You're signed out. Sign in, then try again.",
  device_revoked: "You're signed out. Sign in, then try again.",
  short:
    'That password is too short. Use at least 15 characters: three or four random words work well.',
  weak_password:
    'That password is too short. Use at least 15 characters: three or four random words work well.',
  account_deactivated: 'This account is turned off. Ask the person who runs Pitchkin.',
  disabled: 'This account is turned off. Ask the person who runs Pitchkin.',
  conflict: 'You may already have an account. Sign in with this email and password.',
  may_exist: 'You may already have an account. Sign in with this email and password.',
  token_invalid: "That sign-in didn't work. Type your password again, or use a passkey.",
  passkey_invalid: "That passkey didn't work. Try again, or sign in another way.",
  code_invalid: "That code didn't work. Codes work once each.",
  challenge_invalid: 'That took too long. Try again.',
  forbidden: "This account can't do that.",
  fresh_signin_required: 'Sign in once more to do this.',
  no_account: 'This login has no Pitchkin account.',
  invite_invalid: "This invite link isn't valid anymore. Ask for a new one.",
  already_signed_in: 'Somebody is signed in on this phone. Sign out first to use another account.',
  rejected: "Pitchkin didn't take that. Check what you typed, then try again.",
  name_invalid: "That name can't be used. Type a shorter one, with letters.",
  reset_busy:
    'Reset emails are used up for today. Use a passkey or a recovery code, or try again tomorrow.',
  signed_out_now: "You're signed out now. Tap again to go on.",
  sent_now: 'Your changes are sent. Tap again to go on.',
  signing_out: "This phone hasn't finished signing out. Connect to the internet, then try again.",
  email_exists:
    'That email already has a login. Use its password, reset the password, or use another email.',
  wrong_login: "That email and password don't match.",
  mail_paused: 'Sign-up emails are paused for today. Try again tomorrow, or use a passkey.',
  login_gone: 'Type your password again to go on.',
  firebase_off: "Email and password don't work here. Use a passkey.",
  long: 'That password is too long. Use fewer than 4,000 characters.',
  breached: 'This password has shown up in a data breach. Pick another.',
  no_email: 'Type your email address.',
  no_password: 'Type your password first.',
  no_code: 'Type your recovery code.',
  bad_email: "That doesn't look like an email address. Check it, then try again.",
  unconfirmed: 'Not confirmed yet. Tap the link in the email, then come back.',
  passkey_only: 'This link only works with a passkey.',
  bound: "This invite is for a name in a group, which isn't ready yet.",
  over: 'This sign-up is over. Open your invite link again, or sign in.',
  already: 'This phone has a passkey for your account. You can sign in with it.',
  unsupported: "This phone or browser can't use a passkey here. Use an email and password instead.",
  owner_unsupported:
    "This phone or browser can't use a passkey here. Open the link on another phone or computer.",
  signin_unsure: 'Your sign-in may have gone through. Try again.',
  recovery_unsure:
    'Your sign-in may have gone through. Try again, and use another code if this one is refused.',
  signup_unsure: 'Your account may be ready. Sign in with the passkey you just made.',
  password_unsure:
    'Your account may be ready. Sign in with the email and password you used the first time.',
  add_unsure: 'The passkey may have been added. Try again to be sure.',
  codes_unseen_passkey:
    'You may not have your recovery codes. Making new ones comes in a later version. Keep this passkey safe.',
  codes_unseen_password:
    'You may not have your recovery codes. Making new ones comes in a later version. Next time you sign in with your password, say yes to a passkey.',
};
const ALL = [...(Object.keys(ERROR_STATUS) as ErrorCode[]), ...OTHERS];

describe('the text of an error', () => {
  it.each(ALL)('%s says what to do, and never its own code', (code) => {
    for (const catalog of [english, pseudoLanguage]) {
      const text = say(problemOf(code), catalog);
      expect(text.length).toBeGreaterThan(20);
      // Neither a code, nor what stands for something that was not given.
      expect(text).not.toMatch(/_|[{}]|\u2026/);
      if (Object.hasOwn(ERROR_STATUS, code)) expect(text.toLowerCase()).not.toContain(code);
    }
    expect(say(problemOf(code))).toMatch(/^[A-Z].*\.$/);
  });

  it('never blames the password when nothing was written', () => {
    expect(errorKey('busy')).toBe(errorKey('upstream_unavailable'));
    expect(errorKey('busy')).not.toBe(errorKey('token_invalid'));
    expect(say(problemOf('busy'))).toBe("That didn't go through. Try again in a moment.");
  });

  it('is the one that was agreed for each code', () => {
    expect(Object.fromEntries(ALL.map((code) => [code, say(problemOf(code))]))).toEqual(AGREED);
  });
});

describe('the wait', () => {
  it.each([
    [null, 'Too many tries. Try again later.'],
    [0, 'Too many tries. Try again in 1 minute.'],
    [60, 'Too many tries. Try again in 1 minute.'],
    [61, 'Too many tries. Try again in 2 minutes.'],
    [3_600, 'Too many tries. Try again in 60 minutes.'],
    [3_601, 'Too many tries. Try again in 2 hours.'],
    [86_400, 'Too many tries. Try again in 24 hours.'],
  ])('of %s seconds', (retryAfter, text) => {
    for (const code of ['rate_limited', 'daily_cap', 'too_many'] as const)
      expect(say(problemOf(code, retryAfter))).toBe(text);
  });
});

describe('a refusal', () => {
  it('gives its wait to the text', () => {
    const { args } = problemIn({ ...refusal('rate_limited'), retryAfter: 120 });
    expect(args).toEqual({ unit: 'minutes', n: 2 });
  });

  it('of an invite that is bound to a name says so', () => {
    const bound = { ...refusal('rejected'), reason: 'kind_not_supported' as const };
    expect(problemIn(bound).key).toBe(errorKey('bound'));
    expect(problemIn({ ...bound, reason: 'invalid' }).key).toBe(errorKey('rejected'));
    // The reason belongs to one code alone.
    expect(problemIn({ ...bound, code: 'busy' }).key).toBe(errorKey('busy'));
  });
});
