import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '../../src/auth/keys';
import { newCodes } from '../../src/auth/recovery';
import { overrideDeps, type Deps } from '../../src/deps';
import { Authenticator } from '../helpers/authenticator';
import { dumpAll } from '../helpers/db';
import { fakeRateLimit, memoryLogger } from '../helpers/fakes';
import { call, problemOf } from '../helpers/request';
import {
  beforeBatch,
  cookieOf,
  deviceRow,
  emptyLedger,
  eventsOf,
  expectBudget,
  jobsNow,
  post,
  rowsOf,
  withDb,
  withoutCounters,
} from '../helpers/signin';
import {
  fakePasswords,
  ISSUER,
  makeLink,
  makeToken,
  NOW_S,
  SUBJECT,
  withTokens,
  type Claims,
} from '../helpers/tokens';
import {
  makeAccount,
  makeDevice,
  makeGrant,
  makeGroup,
  makeInvite,
  makeSeat,
  type Invite,
} from '../helpers/world';

const LABEL = 'Browser';
const CODE = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/;

let log = memoryLogger();
let ana = '';
let invite: Invite = { id: '', secret: '' };

/** Replaces some parts beside the fixed time and the log. */
function given(partial: Partial<Deps> = {}): void {
  withTokens({ log, clock: testClock(TEST_EPOCH), ...partial });
}
beforeEach(async () => {
  log = memoryLogger();
  await emptyLedger();
  ana = await makeAccount({ name: 'Ana' });
  invite = await makeInvite(ana);
  given();
});
afterEach(() => overrideDeps(null));

/** Signs up with a password. */
const signUp = async (
  changes: Claims = {},
  cookie?: string,
  using: Invite = invite,
): Promise<Response> =>
  post(
    '/api/auth/signup',
    {
      invite: using,
      idToken: await makeToken({ email: 'bo@example.com', ...changes }),
      displayName: 'Bo',
      locale: 'es',
    },
    cookie,
  );

type Reply = { account: { id: string; name: string }; fresh: boolean; codes: string[] };
const replyOf = async (response: Response): Promise<Reply> => {
  expect(response.status).toBe(200);
  return (await response.json()) as Reply;
};
/** The accounts beside the inviter's. */
const others = async (): Promise<Record<string, unknown>[]> =>
  (await rowsOf('accounts')).filter((row) => row['id'] !== ana);

describe('signing up with a password', () => {
  it('makes the account, its login, 10 codes and its first device', async () => {
    const response = await signUp();
    const cookie = cookieOf(response) as string;
    const { account, fresh, codes } = await replyOf(response);
    expect([account.name, fresh]).toEqual(['Bo', true]);
    expect(await others()).toEqual([
      {
        id: account.id,
        display_name: 'Bo',
        email: 'bo@example.com',
        avatar_file_id: null,
        default_currency: 'USD',
        locale: 'es',
        time_zone: null,
        role: 'member',
        status: 'active',
        merged_into: null,
        invited_by: ana,
        session_epoch: 1,
        notify: '{}',
        event_seq: 1,
        rev: 1,
        pw_updated_at: (NOW_S - 1) * 1_000,
        alerted_at: null,
        created_at: TEST_EPOCH,
        updated_at: TEST_EPOCH,
      },
    ]);
    expect(await rowsOf('auth_links')).toEqual([
      {
        issuer: ISSUER,
        subject: SUBJECT,
        account_id: account.id,
        created_at: TEST_EPOCH,
      },
    ]);
    const [id = ''] = cookie.split('.');
    expect(await deviceRow(id)).toMatchObject({
      kind: 'account',
      account_id: account.id,
      session_epoch: 1,
      auth_at: TEST_EPOCH,
    });
    expect(await eventsOf(account.id)).toEqual([
      ['device.signin', id, { m: 'password', f: 1, l: LABEL }],
    ]);
    expect(await eventsOf(ana)).toEqual([['invite.used', null, { i: invite.id }]]);
    expect(await rowsOf('invites')).toMatchObject([
      { used_at: TEST_EPOCH, used_by: account.id, revoked_at: null },
    ]);
    expect(await jobsNow()).toEqual([]);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(CODE);
    // Only the hashes are kept, under each code's text without its dashes.
    const stored = (await rowsOf('recovery_codes')).map((row) => String(row['code_hash']));
    const hashes = await Promise.all(codes.map((code) => sha256(code.replaceAll('-', ''))));
    expect(stored.sort()).toEqual(hashes.map((hash) => String(Array.from(hash))).sort());
    const all = JSON.stringify([await dumpAll(), log.requests, log.errors]);
    for (const code of codes) {
      expect(all).not.toContain(code);
      expect(all).not.toContain(code.replaceAll('-', ''));
    }
  });

  it('takes a password typed long ago when the token is new, for a late verification', async () => {
    expect((await signUp({ auth_time: NOW_S - 3_600, iat: NOW_S - 300 })).status).toBe(200);
  });

  it('refuses a token that is old, unverified or bad, and writes nothing', async () => {
    const before = await dumpAll();
    for (const changes of [
      { iat: NOW_S - 301 },
      { email_verified: false },
      { email_verified: 'true' },
      { email_verified: undefined },
      { exp: NOW_S },
    ])
      expect(await problemOf(await signUp(changes))).toEqual([401, 'token_invalid']);
    expect(await dumpAll()).toEqual(before);
  });

  it('refuses an invite that is not good', async () => {
    const bad = [
      await makeInvite(ana, { usedAt: TEST_EPOCH - 1 }),
      await makeInvite(ana, { revokedAt: TEST_EPOCH - 1 }),
      await makeInvite(ana, { expiresAt: TEST_EPOCH }),
      await makeInvite(await makeAccount({ status: 'deactivated' })),
      { ...invite, secret: 'A'.repeat(43) },
      { ...invite, id: 'A'.repeat(22) },
      { ...invite, id: 'owner' },
    ];
    const before = await dumpAll();
    for (const each of bad)
      expect(await problemOf(await signUp({}, undefined, each))).toEqual([404, 'invite_invalid']);
    expect(await dumpAll()).toEqual(before);
  });

  it('refuses an invite for a place in a group for now', async () => {
    const group = await makeGroup();
    const bound = await makeInvite(ana, { group, seat: await makeSeat(group) });
    const before = await dumpAll();
    expect(await problemOf(await signUp({}, undefined, bound))).toEqual([
      422,
      'rejected',
      { reason: 'kind_not_supported' },
    ]);
    expect(await dumpAll()).toEqual(before);
  });

  it('refuses a phone that is signed in, and keeps the places of a guest', async () => {
    const signedIn = await makeDevice({ account: ana });
    expect(await problemOf(await signUp({}, signedIn.cookie))).toEqual([409, 'already_signed_in']);
    const group = await makeGroup();
    const guest = await makeDevice();
    await makeGrant(guest.id, group, await makeSeat(group));
    const response = await signUp({}, guest.cookie);
    expect((cookieOf(response) ?? '').split('.')[0]).toBe(guest.id);
    const { account } = await replyOf(response);
    expect(await deviceRow(guest.id)).toMatchObject({ kind: 'account', account_id: account.id });
    expect(await rowsOf('guest_grants')).toHaveLength(1);
  });

  it('says that the login has an account before it looks at the invite', async () => {
    await makeLink(ana);
    for (const using of [invite, { ...invite, secret: 'A'.repeat(43) }])
      expect(await problemOf(await signUp({}, undefined, using))).toEqual([409, 'conflict']);
  });

  it('counts wrong invites of a phone', async () => {
    const guest = await makeDevice();
    const wrong = { ...invite, secret: 'A'.repeat(43) };
    for (let i = 0; i < 10; i += 1) await signUp({}, guest.cookie, wrong);
    expect(await problemOf(await signUp({}, guest.cookie, wrong))).toEqual([429, 'rate_limited']);
  });

  it('notices a password that was reset before the first sign-in', async () => {
    const cookie = cookieOf(await signUp({ iat: NOW_S - 100 }));
    given({ passwords: fakePasswords(TEST_EPOCH - 50_000) });
    const again = await post('/api/auth/signin', { idToken: await makeToken(), locale: 'en' });
    expect(again.status).toBe(200);
    expect((await others())[0]).toMatchObject({ session_epoch: 2 });
    expect(await problemOf(await post('/api/auth/signout', undefined, cookie))).toEqual([
      401,
      'signed_out',
    ]);
  });
});

describe('one invite', () => {
  it('used twice in a row makes one account', async () => {
    expect((await signUp()).status).toBe(200);
    // The same login is told that it has an account, so its phone keeps the login.
    expect(await problemOf(await signUp())).toEqual([409, 'conflict']);
    expect(await problemOf(await signUp({ sub: 'login-cy' }))).toEqual([404, 'invite_invalid']);
    expect(await others()).toHaveLength(1);
  });

  it.each([
    ['the same login', SUBJECT, [409, 'conflict']],
    ['another login', 'login-cy', [404, 'invite_invalid']],
  ])('used at once by %s makes one account', async (_, sub, outcome) => {
    let first = 0;
    const twin = async (): Promise<void> => {
      given();
      first = (await signUp()).status;
    };
    given(withDb(beforeBatch(HOT_STATEMENTS.guardInvite, twin)));
    const second = await signUp({ sub });
    expect(first).toBe(200);
    expect(second.headers.getSetCookie()).toEqual([]);
    expect(await problemOf(second)).toEqual(outcome);
    expect(await others()).toHaveLength(1);
    expect(await rowsOf('recovery_codes')).toHaveLength(10);
    expect(await rowsOf('auth_links')).toHaveLength(1);
    expect(await eventsOf(ana)).toHaveLength(1);
  });

  it.each([
    ['revoked', 'UPDATE invites SET revoked_at = ?1'],
    ['expired', 'UPDATE invites SET expires_at = ?1'],
    ['orphaned', "UPDATE accounts SET status = 'deactivated', updated_at = ?1"],
  ])('that is %s in between makes none', async (_, sql) => {
    const change = (): Promise<unknown> => env.LEDGER.prepare(sql).bind(TEST_EPOCH).run();
    given(withDb(beforeBatch(HOT_STATEMENTS.guardInvite, change)));
    expect(await problemOf(await signUp())).toEqual([404, 'invite_invalid']);
    expect(await others()).toEqual([]);
  });
});

/** Begins to sign up with a passkey and gives the cookie and the options. */
async function begin(
  using: Invite | undefined,
  session?: string,
): Promise<{ response: Response; cookie: string; challenge: string; user: string }> {
  const body = { purpose: 'signup', ...(using === undefined ? {} : { invite: using }) };
  const response = await post('/api/auth/passkey/options', body, session);
  const { options } = (await response.clone().json()) as {
    options?: { challenge: string; user: { id: string } };
  };
  const cookie = (response.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
  return { response, cookie, challenge: options?.challenge ?? '', user: options?.user.id ?? '' };
}

/** Finishes to sign up with a passkey. */
async function finish(
  by: Authenticator,
  at: { cookie: string; challenge: string },
  using: Invite,
  more: Record<string, unknown> = {},
  session?: string,
): Promise<Response> {
  const response = await by.register({ challenge: at.challenge });
  const cookie = [at.cookie, ...(session === undefined ? [] : [`pk_s=${session}`])].join('; ');
  const body = { purpose: 'signup', invite: using, response, displayName: 'Cy', locale: 'en' };
  return call('/api/auth/passkey/verify', {
    method: 'POST',
    body: { ...body, ...more },
    headers: { cookie },
  });
}

describe('signing up with a passkey', () => {
  it('makes the account whose id the passkey was made for', async () => {
    const phone = await Authenticator.create();
    const at = await begin(invite);
    expect(await others()).toEqual([]);
    const response = await finish(phone, at, invite, { label: 'My phone' });
    const cookie = cookieOf(response) as string;
    const { account, codes } = await replyOf(response);
    expect(codes).toHaveLength(10);
    const id = Uint8Array.from(atob(at.user.replaceAll('-', '+').replaceAll('_', '/')), (each) =>
      each.charCodeAt(0),
    );
    const hex = Array.from(id, (byte) => byte.toString(16).padStart(2, '0')).join('');
    expect(account.id.replaceAll('-', '')).toBe(hex);
    expect(await others()).toMatchObject([
      { id: account.id, display_name: 'Cy', email: null, role: 'member', pw_updated_at: null },
    ]);
    expect(await rowsOf('passkeys')).toMatchObject([
      { credential_id: phone.id, account_id: account.id, label: 'My phone' },
    ]);
    expect(await rowsOf('auth_links')).toEqual([]);
    expect(await eventsOf(account.id)).toEqual([
      ['device.signin', cookie.split('.')[0], { m: 'passkey', f: 1, pa: TEST_EPOCH, l: LABEL }],
    ]);
    expect(await eventsOf(ana)).toEqual([['invite.used', null, { i: invite.id }]]);
  });

  it('needs a good invite to begin, and the same one to finish', async () => {
    const other = await makeInvite(ana);
    const phone = await Authenticator.create();
    const outcome = async (using: Invite | undefined, session?: string): Promise<unknown[]> =>
      problemOf((await begin(using, session)).response);
    const none = [404, 'invite_invalid'];
    expect(await outcome(undefined)).toEqual(none);
    expect(await outcome({ ...invite, secret: other.secret })).toEqual(none);
    expect(await outcome(await makeInvite(ana, { usedAt: 1 }))).toEqual(none);
    const signedIn = await makeDevice({ account: ana });
    expect(await outcome(invite, signedIn.cookie)).toEqual([409, 'already_signed_in']);
    const group = await makeGroup();
    const bound = await makeInvite(ana, { group, seat: await makeSeat(group) });
    expect(await outcome(bound)).toEqual([422, 'rejected', { reason: 'kind_not_supported' }]);

    const at = await begin(invite);
    const before = await dumpAll();
    expect(await problemOf(await finish(phone, at, other))).toEqual([401, 'challenge_invalid']);
    const wrong = { ...invite, secret: other.secret };
    expect(await problemOf(await finish(phone, at, wrong))).toEqual(none);
    expect(await dumpAll()).toEqual(before);
  });

  it('needs a name', async () => {
    const at = await begin(invite);
    const response = await finish(await Authenticator.create(), at, invite, {
      displayName: undefined,
    });
    expect((await problemOf(response)).slice(0, 2)).toEqual([422, 'name_invalid']);
  });

  it('works once for each ceremony and once for each invite', async () => {
    const [phone, second] = [await Authenticator.create(), await Authenticator.create()];
    const [at, late] = [await begin(invite), await begin(invite)];
    expect((await finish(phone, at, invite)).status).toBe(200);
    const again = await finish(phone, at, invite);
    expect(again.headers.getSetCookie()).toHaveLength(1);
    expect(await problemOf(again)).toEqual([404, 'invite_invalid']);
    expect(await problemOf(await finish(second, late, invite))).toEqual([404, 'invite_invalid']);
    // Another good invite does not bring a used challenge back.
    const other = await makeInvite(ana);
    expect(await problemOf(await finish(phone, at, other))).toEqual([401, 'challenge_invalid']);
    expect(await others()).toHaveLength(1);
  });

  it('that a network brings twice is never told busy or a bad name the second time', async () => {
    // After those two the app has the phone forget the new passkey, which must open no account then.
    const [phone, at] = [await Authenticator.create(), await begin(invite)];
    let first: Response | undefined;
    const once = (session?: string): Promise<Response> => finish(phone, at, invite, {}, session);
    given(
      withDb(
        beforeBatch(HOT_STATEMENTS.guardInvite, async () => {
          given();
          first = await once();
        }),
      ),
    );
    const used = [404, 'invite_invalid'];
    expect(await problemOf(await once())).toEqual(used);
    expect(first?.status).toBe(200);
    given();
    expect(await problemOf(await once())).toEqual(used);
    const session = cookieOf(first as Response) ?? '';
    expect(await problemOf(await once(session))).toEqual([401, 'challenge_invalid']);
    given({ rate: fakeRateLimit(false) });
    expect((await problemOf(await once())).slice(0, 2)).toEqual([429, 'rate_limited']);
    given({ clock: testClock(TEST_EPOCH + 600_000) });
    expect(await problemOf(await once())).toEqual([401, 'challenge_invalid']);
    expect(await rowsOf('passkeys')).toHaveLength(1);
  });

  it('that loses its invite in the last moment makes nothing', async () => {
    const [phone, second] = [await Authenticator.create(), await Authenticator.create()];
    const [at, late] = [await begin(invite), await begin(invite)];
    const twin = async (): Promise<void> => {
      given();
      expect((await finish(phone, at, invite)).status).toBe(200);
    };
    given(withDb(beforeBatch(HOT_STATEMENTS.guardInvite, twin)));
    expect(await problemOf(await finish(second, late, invite))).toEqual([404, 'invite_invalid']);
    expect(await others()).toHaveLength(1);
    expect(await rowsOf('passkeys')).toHaveLength(1);
  });

  it('makes nothing when a group has the id that the options told', async () => {
    const [phone, at] = [await Authenticator.create(), await begin(invite)];
    const text = atob(at.user.replaceAll('-', '+').replaceAll('_', '/'));
    const hex = Array.from(text, (each) => each.charCodeAt(0).toString(16).padStart(2, '0'));
    const id = hex.join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    await makeGroup({ id });
    const before = await withoutCounters();
    const refused = [401, 'challenge_invalid'];
    expect(await problemOf(await finish(phone, at, invite))).toEqual(refused);
    expect(await withoutCounters()).toEqual(before);
    // A new beginning has a new id.
    expect((await finish(phone, await begin(invite), invite)).status).toBe(200);
  });

  it('takes no passkey that another account has', async () => {
    const phone = await Authenticator.create();
    await finish(phone, await begin(invite), invite);
    const other = await makeInvite(ana);
    const before = await withoutCounters();
    expect(await problemOf(await finish(phone, await begin(other), other))).toEqual([
      401,
      'challenge_invalid',
    ]);
    expect(await withoutCounters()).toEqual(before);
  });
});

describe('the counts and the budget', () => {
  it('of sign-ups hold', async () => {
    const add = vi.fn();
    given({ usage: { add, flushDue: () => false } as never });
    await signUp();
    expect(add).toHaveBeenCalledWith('accounts', 1);
    const second = await makeInvite(ana);
    await expectBudget('POST /api/auth/signup#invited', given, () =>
      signUp({ sub: 'login-cy' }, undefined, second),
    );
    const third = await makeInvite(ana);
    await expectBudget('POST /api/auth/passkey/options#signup', given, async () => {
      return (await begin(third)).response;
    });
    const at = await begin(third);
    const phone = await Authenticator.create();
    await expectBudget('POST /api/auth/passkey/verify#signup', given, () =>
      finish(phone, at, third),
    );
  });
});

describe('new recovery codes', () => {
  it('hold 80 random bits each, in letters that are not mistaken for others', async () => {
    const { shown, hashes } = await newCodes({
      fill: (bytes) => bytes.fill(0xff),
    } as ReturnType<typeof seededRng>);
    expect(shown).toEqual(Array.from({ length: 10 }, () => 'ZZZZ-ZZZZ-ZZZZ-ZZZZ'));
    expect(hashes[0]).toEqual(await sha256('Z'.repeat(16)));
    let next = 0;
    const counting = { fill: (bytes: Uint8Array) => bytes.map(() => next++) };
    const { shown: counted } = await newCodes(counting as ReturnType<typeof seededRng>);
    // Bytes 0 to 9 in groups of 5 bits.
    expect(counted[0]).toBe('000G-40R4-0M30-E209');
  });
});
