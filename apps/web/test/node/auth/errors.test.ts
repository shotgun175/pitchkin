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
  ...(['passkey_only', 'bound', 'already', 'unsupported', 'signin_unsure'] as const),
  ...(['signup_unsure', 'add_unsure', 'codes_unseen_passkey', 'codes_unseen_password'] as const),
];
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

  it.each<[AuthCode, string]>([
    ['breached', 'This password has shown up in a data breach. Pick another.'],
    ['mail_paused', 'Sign-up emails are paused for today. Try again tomorrow, or use a passkey.'],
    ['email_exists', 'That email already has a login. Use its password, or another email.'],
    ['unconfirmed', 'Not confirmed yet. Tap the link in the email, then come back.'],
    ['invite_invalid', "This invite link isn't valid anymore. Ask for a new one."],
    ['may_exist', 'You may already have an account. Sign in with this email and password.'],
    ['passkey_only', 'This link only works with a passkey.'],
    ['wrong_login', "That email and password don't match."],
    ['no_account', 'This login has no Pitchkin account.'],
    ['account_deactivated', 'This account is turned off. Ask the person who runs Pitchkin.'],
    ['code_invalid', "That code didn't work. Codes work once each."],
    ['signup_unsure', 'Your account may be ready. Sign in with the passkey you just made.'],
    ['signin_unsure', 'Your sign-in may have gone through. Try again.'],
    [
      'codes_unseen_passkey',
      'Your recovery codes were never shown. Making new ones comes in a later version. Keep this passkey safe.',
    ],
    [
      'codes_unseen_password',
      'Your recovery codes were never shown. Making new ones comes in a later version. Add a passkey as your second way in.',
    ],
  ])('%s is as it was agreed', (code, text) => {
    expect(say(problemOf(code))).toBe(text);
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
