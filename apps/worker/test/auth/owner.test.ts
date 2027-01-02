import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps, type Deps } from '../../src/deps';
import { Authenticator } from '../helpers/authenticator';
import { dumpAll } from '../helpers/db';
import { call, problemOf } from '../helpers/request';
import {
  beforeBatch,
  cookieOf,
  emptyLedger,
  eventsOf,
  post,
  rowsOf,
  withDb,
} from '../helpers/signin';
import { fakePasswords, makeToken, withTokens } from '../helpers/tokens';
import { makeOwnerInvite, type Invite } from '../helpers/world';

let owner: Invite = { id: 'owner', secret: '' };
/** Replaces some parts beside the fixed time. */
const given = (partial: Partial<Deps> = {}): void => {
  withTokens({ clock: testClock(TEST_EPOCH), ...partial });
};
beforeEach(async () => {
  await emptyLedger();
  owner = await makeOwnerInvite();
  given();
});
afterEach(() => overrideDeps(null));

/** Begins to sign up with the owner's link. */
const begin = (invite = owner): Promise<Response> =>
  post('/api/auth/passkey/options', { purpose: 'signup', invite });

/** What finishing needs of an answer to begin. */
type Begun = { challenge: string; cookie: string };
/** Begins, and reads the answer. */
async function begun(): Promise<Begun> {
  const response = await begin();
  const { options } = (await response.json()) as { options: { challenge: string } };
  const cookie = (response.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
  return { challenge: options.challenge, cookie };
}

/** Finishes what begin began. */
async function finish(by: Authenticator, { challenge, cookie }: Begun): Promise<Response> {
  const response = await by.register({ challenge });
  return call('/api/auth/passkey/verify', {
    method: 'POST',
    body: { purpose: 'signup', invite: owner, response, displayName: 'Ana', locale: 'en' },
    headers: { cookie },
  });
}
const meta = async (): Promise<unknown> =>
  env.LEDGER.prepare("SELECT value FROM meta WHERE key = 'owner_setup_done'").first('value');

describe('the first account', () => {
  it('has the role of the owner, and the link works once', async () => {
    const [first, late] = [await begun(), await begun()];
    const response = await finish(await Authenticator.create(), first);
    expect(cookieOf(response)).toBeDefined();
    const { account, codes } = (await response.json()) as {
      account: { id: string };
      codes: string[];
    };
    expect(codes).toHaveLength(10);
    expect(await rowsOf('accounts')).toMatchObject([
      { id: account.id, role: 'owner', invited_by: null, email: null },
    ]);
    expect(await meta()).toBe(account.id);
    expect((await eventsOf(account.id)).map(([kind]) => kind)).toEqual(['device.signin']);

    const none = [404, 'invite_invalid'];
    expect(await problemOf(await begin())).toEqual(none);
    expect(await problemOf(await finish(await Authenticator.create(), late))).toEqual(none);
    expect(await problemOf(await post('/api/invites/check', owner))).toEqual(none);
    expect(await rowsOf('accounts')).toHaveLength(1);
  });

  it('is made once when two phones finish at once', async () => {
    const [first, late] = [await begun(), await begun()];
    const twin = async (): Promise<void> => {
      given();
      expect((await finish(await Authenticator.create(), first)).status).toBe(200);
    };
    given(withDb(beforeBatch(HOT_STATEMENTS.metaPut, twin)));
    expect(await problemOf(await finish(await Authenticator.create(), late))).toEqual([
      404,
      'invite_invalid',
    ]);
    expect(await rowsOf('accounts')).toHaveLength(1);
  });

  it('never has a password', async () => {
    given({ passwords: fakePasswords(TEST_EPOCH) });
    const before = await dumpAll();
    const body = { invite: owner, idToken: await makeToken(), displayName: 'Ana', locale: 'en' };
    expect(await problemOf(await post('/api/auth/signup', body))).toEqual([403, 'forbidden']);
    const wrong = { ...body, invite: { ...owner, secret: 'A'.repeat(43) } };
    expect(await problemOf(await post('/api/auth/signup', wrong))).toEqual([404, 'invite_invalid']);
    expect(await dumpAll()).toEqual(before);
  });

  it('is over when its hour is, also for a sign-up that began in time', async () => {
    const at = await begun();
    given({ clock: testClock(TEST_EPOCH + 1) });
    const none = [404, 'invite_invalid'];
    expect(await problemOf(await begin())).toEqual(none);
    expect(await problemOf(await post('/api/invites/check', owner))).toEqual(none);
    expect(await problemOf(await finish(await Authenticator.create(), at))).toEqual(none);
    expect(await rowsOf('accounts')).toEqual([]);
  });

  it('does not work without a time at which it ends', async () => {
    await emptyLedger();
    owner = await makeOwnerInvite(null);
    expect(await problemOf(await begin())).toEqual([404, 'invite_invalid']);
    await env.LEDGER.prepare(
      "INSERT INTO meta (key, value) VALUES ('owner_invite_until', 'soon')",
    ).run();
    expect(await problemOf(await begin())).toEqual([404, 'invite_invalid']);
  });

  it('can start over, as the handbook says, when the answer with the codes was lost', async () => {
    const page = Object.values(
      import.meta.glob('../../../../handbook/operations/deploy.md', {
        query: '?raw',
        import: 'default',
        eager: true,
      }),
    )[0];
    const [, sql = ''] = /--command "(UPDATE accounts [^"]+)"/.exec(page ?? '') ?? [];
    const old = await Authenticator.create();
    const cookie = cookieOf(await finish(old, await begun()));
    expect((await post('/api/sync', {}, cookie)).status).toBe(400);

    await env.LEDGER.batch(sql.split(';').map((each) => env.LEDGER.prepare(each)));
    // The first link has some of its hour left, and is over all the same.
    expect(await problemOf(await begin())).toEqual([404, 'invite_invalid']);
    owner = await makeOwnerInvite();
    const again = await finish(await Authenticator.create(), await begun());
    const { account, codes } = (await again.json()) as { account: { id: string }; codes: string[] };
    expect(codes).toHaveLength(10);
    expect(await meta()).toBe(account.id);
    expect((await rowsOf('accounts')).filter(({ role }) => role === 'owner')).toMatchObject([
      { id: account.id },
    ]);
    // The phone of the old account is signed out.
    given();
    expect((await post('/api/sync', {}, cookie)).status).toBe(401);
  });

  it('needs the whole secret', async () => {
    for (const secret of ['A'.repeat(43), `${owner.secret.slice(0, 42)}-`])
      expect(await problemOf(await begin({ ...owner, secret }))).toEqual([404, 'invite_invalid']);
  });
});
