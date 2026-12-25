import type * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import {
  FreshSchema,
  InviteCheckSchema,
  PasskeyOptionsSchema,
  PasskeyVerifySchema,
  PasswordChangedSchema,
  PwnedRangeSchema,
  RecoverySchema,
  ResetSchema,
  SigninSchema,
  SignupSchema,
} from '../../src/api/auth';
import { JoinPeekSchema, JoinSchema } from '../../src/api/join';
import { PushSubscriptionSchema } from '../../src/api/push';
import { parseWith } from '../../src/schemas/issues';

const GROUP = '0199f2a0-0000-7000-8000-0000000000aa';
const SEAT = 's000000001';
const SECRET = 'abcdefghijklmnopqrstuv';
const invite = { id: 'ABCDEFGHIJKLMNOPQRSTU_', secret: `${SECRET}${SECRET}`.slice(1) };
const locale = 'en-US';
const idToken = 'aaa.bbb.ccc';

/** Every body with a valid example. */
const BODIES: Record<string, [v.GenericSchema, Record<string, unknown>]> = {
  signin: [SigninSchema, { idToken, locale }],
  signup: [SignupSchema, { invite, idToken, displayName: 'Ana', locale }],
  fresh: [FreshSchema, { idToken }],
  passwordChanged: [PasswordChangedSchema, { idToken }],
  reset: [ResetSchema, { email: 'ana@example.com', locale }],
  recovery: [RecoverySchema, { code: 'ABCD-EFGH-JKMN-PQRS', locale }],
  pwned: [PwnedRangeSchema, { prefix: '21bD1' }],
  options: [PasskeyOptionsSchema, { purpose: 'signup', invite }],
  verify: [
    PasskeyVerifySchema,
    {
      purpose: 'signup',
      response: { id: 'x' },
      invite,
      displayName: 'Ana',
      label: 'Phone',
      locale,
    },
  ],
  invite: [InviteCheckSchema, invite],
  peek: [JoinPeekSchema, { group: GROUP, secret: SECRET }],
  join: [JoinSchema, { group: GROUP, secret: SECRET, seat: SEAT, restore: true, locale }],
  push: [
    PushSubscriptionSchema,
    { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'BPk', auth: 'dGk' } },
  ],
};

/** The issues of a body with some fields changed; undefined takes a field away. */
function issuesOf(name: string, change: Record<string, unknown>): unknown {
  const [schema, body] = BODIES[name] as [v.GenericSchema, Record<string, unknown>];
  const input = Object.fromEntries(
    Object.entries({ ...body, ...change }).filter(([, value]) => value !== undefined),
  );
  const result = parseWith(schema, input);
  return result.ok ? [] : result.issues;
}

describe('the bodies of sign-in, invites, joining and push', () => {
  it.each(Object.keys(BODIES))('takes a valid %s body and refuses an unknown key', (name) => {
    expect(issuesOf(name, {})).toEqual([]);
    expect(issuesOf(name, { extra: 1 })).toEqual([{ path: '', code: 'unknown_key' }]);
  });

  it('takes the shortest bodies', () => {
    expect(issuesOf('options', { purpose: 'signin', invite: undefined })).toEqual([]);
    const bare = { purpose: 'fresh', invite: undefined, displayName: undefined, label: undefined };
    expect(issuesOf('verify', bare)).toEqual([]);
    expect(issuesOf('invite', { id: 'owner' })).toEqual([]);
    expect(issuesOf('join', { restore: undefined })).toEqual([]);
  });

  it.each<[string, string, Record<string, unknown>, string, string]>([
    [
      'a token of 4,097 characters',
      'signin',
      { idToken: 'a'.repeat(4_097) },
      'idToken',
      'too_long',
    ],
    ['an empty token', 'fresh', { idToken: '' }, 'idToken', 'empty'],
    ['a locale with an underscore', 'signin', { locale: 'en_US' }, 'locale', 'invalid'],
    [
      'a locale of 21 characters',
      'reset',
      { locale: 'en-aaaaaaaa-bbbb-cccc' },
      'locale',
      'too_long',
    ],
    ['an email without @', 'reset', { email: 'ana.example.com' }, 'email', 'invalid'],
    ['an email with two @', 'reset', { email: 'ana@x@example.com' }, 'email', 'invalid'],
    [
      'an email of 255 characters',
      'reset',
      { email: `${'a'.repeat(243)}@example.com` },
      'email',
      'too_long',
    ],
    ['an email with a space', 'reset', { email: 'ana b@example.com' }, 'email', 'invalid'],
    ['an email with a line break', 'reset', { email: 'ana@example.com\n' }, 'email', 'invalid'],
    [
      'an email with a wide space',
      'reset',
      { email: 'ana@\u{3000}example.com' },
      'email',
      'invalid',
    ],
    [
      'an email with a control character',
      'reset',
      { email: 'a\u{0}@example.com' },
      'email',
      'invalid',
    ],
    [
      'an email with half a character',
      'reset',
      { email: 'a\ud83d@example.com' },
      'email',
      'invalid',
    ],
    ['an email without a name', 'reset', { email: '@example.com' }, 'email', 'invalid'],
    ['a display name of 41', 'signup', { displayName: 'x'.repeat(41) }, 'displayName', 'too_long'],
    ['a device label of 41', 'verify', { label: 'x'.repeat(41) }, 'label', 'too_long'],
    [
      'a new name of 41',
      'join',
      { seat: undefined, newSeat: { id: 's000000001', name: 'x'.repeat(41) } },
      'newSeat.name',
      'too_long',
    ],
    [
      'a push key of 129',
      'push',
      { keys: { p256dh: 'x'.repeat(129), auth: 'x' } },
      'keys.p256dh',
      'too_long',
    ],
    [
      'a push secret of 129',
      'push',
      { keys: { p256dh: 'x', auth: 'x'.repeat(129) } },
      'keys.auth',
      'too_long',
    ],
    ['a prefix of 6 characters', 'pwned', { prefix: '21bD12' }, 'prefix', 'invalid'],
    ['a prefix that is not hexadecimal', 'pwned', { prefix: '21bG1' }, 'prefix', 'invalid'],
    ['a code of 41 characters', 'recovery', { code: 'A'.repeat(41) }, 'code', 'too_long'],
    ['an invite id of another word', 'invite', { id: 'admin' }, 'id', 'invalid'],
    [
      'an invite secret of 42 characters',
      'invite',
      { secret: 'a'.repeat(42) },
      'secret',
      'invalid',
    ],
    ['a blank display name', 'signup', { displayName: ' ' }, 'displayName', 'name_invalid'],
    ['another purpose', 'options', { purpose: 'delete' }, 'purpose', 'enum'],
    ['a response that is no object', 'verify', { response: 'x' }, 'response', 'type'],
    [
      'both a name and a new name',
      'join',
      { newSeat: { id: 's000000001', name: 'Bo' } },
      'seat',
      'invalid',
    ],
    [
      'a new name without an id',
      'join',
      { seat: undefined, newSeat: { name: 'Bo' } },
      'newSeat.id',
      'missing',
    ],
    [
      'an id of a new name that is none of a name',
      'join',
      { seat: undefined, newSeat: { id: 'S000000001', name: 'Bo' } },
      'newSeat.id',
      'seat_id',
    ],
    ['neither a name nor a new name', 'join', { seat: undefined }, 'seat', 'invalid'],
    ['a link secret of 23 characters', 'peek', { secret: `${SECRET}w` }, 'secret', 'invalid'],
    [
      'an endpoint of 1,025 characters',
      'push',
      { endpoint: `https://${'a'.repeat(1_017)}` },
      'endpoint',
      'too_long',
    ],
    ['a missing key', 'push', { keys: { auth: 'dGk' } }, 'keys.p256dh', 'missing'],
  ])('refuses %s', (_what, name, change, path, code) => {
    expect(issuesOf(name, change)).toEqual([{ path, code }]);
  });

  it('takes a token of 4,096 characters, the test language and an email of 254 characters', () => {
    expect(issuesOf('signin', { idToken: 'a'.repeat(4_096), locale: 'en-XA' })).toEqual([]);
    for (const email of [
      `${'a'.repeat(242)}@example.com`,
      'a@b',
      'ana+\u{1f600}\u{e9}@example.com',
    ])
      expect(issuesOf('reset', { email })).toEqual([]);
  });

  it('takes names and push keys at their limits', () => {
    const name = 'x'.repeat(40);
    expect(issuesOf('signup', { displayName: name })).toEqual([]);
    expect(issuesOf('verify', { label: name })).toEqual([]);
    const key = 'x'.repeat(128);
    expect(issuesOf('push', { keys: { p256dh: key, auth: key } })).toEqual([]);
  });

  it('normalizes the names a person typed', () => {
    const parsed = parseWith(JoinSchema, {
      group: GROUP,
      secret: SECRET,
      newSeat: { id: 's000000001', name: '  Bo   Lee ' },
      locale,
    });
    expect(parsed).toMatchObject({
      ok: true,
      value: { newSeat: { id: 's000000001', name: 'Bo Lee' } },
    });
    const signup = parseWith(SignupSchema, { invite, idToken, displayName: ' Ana  L ', locale });
    expect(signup).toMatchObject({ ok: true, value: { displayName: 'Ana L' } });
  });

  it('never puts a value that was sent into an issue', () => {
    const sentinel = 'SENTINEL_@_@'.repeat(400);
    for (const [name, [, body]] of Object.entries(BODIES))
      for (const key of Object.keys(body)) {
        const issues = issuesOf(name, { [key]: sentinel });
        expect(issues, `${name} ${key}`).not.toEqual([]);
        expect(JSON.stringify(issues)).not.toContain('SENTINEL');
      }
  });
});
