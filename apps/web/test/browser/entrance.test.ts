import { TEST_EPOCH, testClock, type TestClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Entrance, type EntrancePorts } from '../../src/lib/auth/entrance.svelte';
import { firebaseClient } from '../../src/lib/auth/firebase';
import { FakeSettings, FakeSignups } from '../node/auth/fakes';
import { CONFIG, FakeGoogle } from '../node/auth/google';
import { FakeWeb, type Answer } from '../node/auth/web';

// The screen has no button any more for what is tried here. What is behind it must hold by itself all the same.

const EMAIL = 'ana@example.com';
const PASSWORD = 'four words nobody knows';
const BUSY: Answer = { status: 409, json: { code: 'busy' } };
const ANA = { account: { id: 'a', name: 'Ana' }, fresh: true, me: { account: 'a', tag: 't' } };

let clock: TestClock;
let web: FakeWeb;
let entrance: Entrance;
let says: Answer[];
/** What the app says of itself, and what waits on the phone. */
let app: ReturnType<typeof fakeApp>;
let outbox: object[];

function fakeApp() {
  const store = { meta: () => ({ identity: null }), outbox: () => outbox };
  return {
    ...{ phase: 'signed_out', identity: null, online: true, asking: false },
    unsent: { keptGuest: 0, waiting: 0, blocked: 0 },
    store: { read: (look: (s: typeof store) => unknown) => Promise.resolve(look(store)) },
    settings: new FakeSettings(),
    signup: new FakeSignups(),
    enter: (ask: () => unknown) => ask(),
    finishSignOut: () => Promise.resolve(true),
    ...{ syncNow: () => Promise.resolve(), askWho: () => undefined },
  };
}

beforeEach(() => {
  clock = testClock(TEST_EPOCH);
  const google = new FakeGoogle();
  google.add(EMAIL, PASSWORD, true);
  says = [];
  web = new FakeWeb().install();
  web.answer = (r) => google.answer(r) ?? says.shift() ?? { json: ANA };
  outbox = [];
  app = fakeApp();
  entrance = new Entrance({
    app: app as unknown as EntrancePorts['app'],
    firebase: firebaseClient(CONFIG, web.fetch),
    clock,
    locale: () => 'en',
    hasPasskey: () => Promise.resolve(false),
  });
});
afterEach(() => {
  entrance.leave();
  vi.unstubAllGlobals();
});

const sentTo = (end: string): number => web.sent.filter(({ url }) => url.endsWith(end)).length;
/** Signs in with a password that a busy server did not look at, and gives what "Try again" does. */
async function failed(): Promise<() => Promise<boolean>> {
  says = [BUSY];
  expect(await entrance.password(() => ({ email: EMAIL, password: PASSWORD }))).toBe(false);
  const again = entrance.told?.again;
  if (!again) throw new Error('it cannot be tried again');
  expect(sentTo('/signin')).toBe(1);
  return again;
}

it('goes on with the login of the last try as long as the person stays', async () => {
  const again = await failed();
  expect(await again()).toBe(true);
  expect(sentTo('/signin')).toBe(2);
});

it.each<[string, () => unknown]>([
  ['another step', () => entrance.open('code')],
  ['a question that was put away', () => entrance.close()],
  ['a page that was hidden', () => entrance.forget()],
  ['another way in', () => entrance.code(() => 'ABCDEFGHJKMNPQRS')],
])('has forgotten the login after %s', async (_after, happens) => {
  const again = await failed();
  await happens();
  expect(await again()).toBe(false);
  expect(sentTo('/signin')).toBe(1);
  expect(entrance.told?.problem.key).toBe('auth.error.login_gone');
});

it('keeps nothing of a login that would be good for longer than the sign-in', async () => {
  await failed();
  const { now } = (entrance as unknown as { signin: { now: { login: object } } }).signin;
  expect(Object.keys(now.login).sort()).toEqual(['idToken', 'uid']);
});

it.each<[string, () => void]>([
  ['offline', () => (app.online = false)],
  ['signing_out', () => (app.finishSignOut = () => Promise.resolve(false))],
  ['again', () => (app.store.read = () => Promise.reject(new Error('the store is closed')))],
])('says in the question what goes wrong before it is settled: %s', async (key, breaks) => {
  outbox = [{ id: 'one', queuedAt: 1, reason: null, by: { account: null, tag: 't' } }];
  app.unsent.keptGuest = 1;
  expect(await entrance.passkey()).toBe(false);
  expect(entrance.question).toMatchObject({ isStuck: false, why: null, waiting: 1 });
  breaks();
  await entrance.sendFirst();
  const why = { key: `auth.error.${key}` };
  expect(entrance.question).toMatchObject({ ids: ['one'], isStuck: true, why });
  // It covers the screen, where nobody would see it.
  expect(entrance.told).toBeNull();
  expect(web.sent).toEqual([]);
});

it('takes a question away with the step it came from', async () => {
  outbox = [{ id: 'one', queuedAt: 1, reason: null, by: { account: null, tag: 't' } }];
  app.unsent.keptGuest = 1;
  entrance.open('code');
  await entrance.code(() => 'ABCDEFGHJKMNPQRS');
  expect(entrance.question).not.toBeNull();
  entrance.open('ways');
  expect(entrance.question).toBeNull();
  await entrance.sendFirst();
  await entrance.agree();
  expect(web.sent).toEqual([]);
});

it('says nothing of an empty field while a try runs', async () => {
  let letGo: (a: Answer) => void = () => undefined;
  web.answer = () => new Promise((done) => (letGo = done));
  const trying = entrance.code(() => 'ABCDEFGHJKMNPQRS');
  await vi.waitFor(() => expect(web.sent).toHaveLength(1));
  expect(entrance.lacks('password')).toBe(false);
  expect(entrance.told).toBeNull();
  letGo(BUSY);
  await trying;
});
