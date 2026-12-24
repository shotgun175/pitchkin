import type { SyncReply } from '@pitchkin/engine';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { Authenticator, storePasskey } from '../helpers/authenticator';
import { askJoin, BO, shared } from '../helpers/join';
import { call } from '../helpers/request';
import { cookieOf, emptyLedger, post, rowsOf } from '../helpers/signin';
import { fakePasswords, makeLink, makeToken, setPasswordTime, withTokens } from '../helpers/tokens';
import { makeAccount, makeCode, makeDevice, makeGrant, makeInvite, tagOf } from '../helpers/world';

const PW = TEST_EPOCH - 86_400_000;
const CODE = '01AB23CD45EF67GH';
const phone = await Authenticator.create();
const newPhone = await Authenticator.create();

type Me = SyncReply['me'];
let account = '';
let group = '';

beforeEach(async () => {
  await emptyLedger();
  account = await makeAccount();
  await makeLink(account);
  await setPasswordTime(account, PW);
  await makeCode(account, CODE);
  await storePasskey(account, phone);
  group = (await shared()).g;
  withTokens({ clock: testClock(TEST_EPOCH), passwords: fakePasswords(PW) });
});
afterEach(() => overrideDeps(null));

/** Who the next sync says the holder of a cookie is. */
async function whoSyncs(cookie: string): Promise<Me> {
  const body = {
    ...{ tag: null, account: null, cursors: {}, account_seq: null, account_rev: null },
    ...{ client_version: '1.0.0', ops: [], diag: null },
  };
  const response = await call('/api/sync', { method: 'POST', body, cookie });
  expect(response.status).toBe(200);
  return ((await response.json()) as SyncReply).me;
}

/** Signs in with a password. */
const signIn = async (cookie?: string): Promise<Response> =>
  post('/api/auth/signin', { idToken: await makeToken(), locale: 'es' }, cookie);

/** Goes through a ceremony with a passkey, from its beginning. */
async function ceremony(purpose: string, more: object = {}, session?: string): Promise<Response> {
  const begun = await post('/api/auth/passkey/options', { purpose, ...more }, session);
  const { options } = (await begun.clone().json()) as { options: { challenge: string } };
  const sealed = (begun.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
  const isOld = purpose === 'signin';
  const response = isOld ? await phone.signIn(options) : await newPhone.register(options);
  const name = purpose === 'signup' ? { displayName: 'Bo' } : {};
  return call('/api/auth/passkey/verify', {
    method: 'POST',
    body: { purpose, response, locale: 'es', ...more, ...name },
    headers: { cookie: [...(session ? [`pk_s=${session}`] : []), sealed].join('; ') },
  });
}

/** The device and the account an answer speaks of are those of the cookie the phone has after it. */
async function expectWho(response: Response, before?: string): Promise<Me> {
  expect(response.status).toBe(200);
  const cookie = cookieOf(response) ?? before ?? '';
  const { me } = (await response.json()) as { me: Me };
  const [device = ''] = cookie.split('.');
  expect(me).toEqual({
    account: expect.toBeOneOf([null, expect.any(String)]),
    tag: await tagOf(device),
  });
  expect(me).toEqual(await whoSyncs(cookie));
  return me;
}

describe('an answer that can change who a phone is', () => {
  it('says so after a join of a new phone', async () => {
    const response = await askJoin(group, { seat: BO });
    expect((await expectWho(response)).account).toBeNull();
  });

  it('says the same device after a join of a phone that has a session', async () => {
    const guest = await makeDevice();
    const { tag } = await expectWho(await askJoin(group, { seat: BO }, guest.cookie), guest.cookie);
    expect(tag).toBe(await tagOf(guest.id));
    const known = await makeDevice({ account });
    const mine = await expectWho(
      await askJoin(group, { newSeatName: 'Ana' }, known.cookie),
      known.cookie,
    );
    expect(mine).toEqual({ account, tag: await tagOf(known.id) });
  });

  it('says it for a place that the phone has already', async () => {
    const guest = await makeDevice();
    await makeGrant(guest.id, group, BO);
    const devices = (await rowsOf('devices')).length;
    const me = await expectWho(await askJoin(group, { seat: BO }, guest.cookie), guest.cookie);
    expect(me).toEqual({ account: null, tag: await tagOf(guest.id) });
    expect((await rowsOf('devices')).length).toBe(devices);
  });

  it('says it again when the first answer to a join was lost', async () => {
    const first = await askJoin(group, { seat: BO });
    const cookie = cookieOf(first) ?? '';
    // The phone took the cookie, and was stopped before it read the rest.
    const again = await askJoin(group, { seat: BO }, cookie);
    expect(await again.clone().json()).toEqual(await first.json());
    expect((await expectWho(again, cookie)).account).toBeNull();
  });

  it('says another device when the cookie was lost as well', async () => {
    const first = await expectWho(await askJoin(group, { seat: BO }));
    const again = await expectWho(await askJoin(group, { seat: BO }));
    expect(again.account).toBeNull();
    expect(again.tag).not.toBe(first.tag);
  });

  it('says so after a sign-in, on a new device and on that of a guest', async () => {
    expect((await expectWho(await signIn())).account).toBe(account);
    const guest = await makeDevice();
    const me = await expectWho(await signIn(guest.cookie));
    expect(me).toEqual({ account, tag: await tagOf(guest.id) });
  });

  it('says the same device after a fresh sign-in', async () => {
    const known = await makeDevice({ account });
    const response = await post('/api/auth/fresh', { idToken: await makeToken() }, known.cookie);
    expect(await expectWho(response)).toEqual({ account, tag: await tagOf(known.id) });
  });

  it('says so after a recovery code', async () => {
    const response = await post('/api/auth/recovery', { code: CODE, locale: 'es' });
    expect((await expectWho(response)).account).toBe(account);
  });

  it('says so after a sign-in with a passkey, and the same after one was added', async () => {
    const response = await ceremony('signin');
    const cookie = cookieOf(response) ?? '';
    const me = await expectWho(response);
    expect(me.account).toBe(account);
    expect(await expectWho(await ceremony('add', {}, cookie), cookie)).toEqual(me);
  });

  it('says so after a sign-up with a password, and with a passkey', async () => {
    const guest = await makeDevice();
    const body = { displayName: 'Bo', locale: 'es' };
    const idToken = await makeToken({ sub: 'login-bo', email: 'bo@example.com' });
    const invite = await makeInvite(account);
    const response = await post('/api/auth/signup', { invite, idToken, ...body }, guest.cookie);
    const bo = await expectWho(response);
    expect(bo.tag).toBe(await tagOf(guest.id));
    const third = await expectWho(await ceremony('signup', { invite: await makeInvite(account) }));
    expect(new Set([null, account, bo.account, third.account]).size).toBe(4);
  });
});
