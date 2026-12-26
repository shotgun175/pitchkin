import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../../src/lib/app/app.svelte';
import { hasMarker, leftovers, PENDING, setMarker } from '../../../src/lib/app/wipe';
import { call } from '../../../src/lib/auth/api';
import { errorKey } from '../../../src/lib/auth/errors';
import { firebaseClient } from '../../../src/lib/auth/firebase';
import { PasswordSignIn } from '../../../src/lib/auth/signin';
import { PasswordSignup } from '../../../src/lib/auth/signup';
import { CONFIG, FakeGoogle } from '../../node/auth/google';
import { FakeWeb, type Answer } from '../../node/auth/web';
import { addBill } from '../../node/sync/helpers/make';
import { ANA } from '../../node/sync/helpers/phone';
import { asks, MOM, problem, signedIn, World } from '../app/tab';
import { deleteDatabase, until } from '../db/names';

// The sign-up and the sign-in on the real app: its stores, its sign-out and the locks of the browser.

const EMAIL = 'ana@example.com';
const PASSWORD = 'four words nobody knows';
const INPUT = {
  invite: { id: 'invite-1', secret: 'the-secret-of-the-link' },
  name: 'Ana',
  email: EMAIL,
  password: PASSWORD,
};
const CODES = ['one', 'two'];

let world: World;
let web: FakeWeb;
let google: FakeGoogle;
/** Whether the login had an account when it was asked for. */
let hasAccount: boolean;
beforeEach(() => {
  world = new World();
  world.session = null;
  google = new FakeGoogle();
  hasAccount = true;
  web = new FakeWeb().install();
  web.answer = (r) => google.answer(r) ?? ours(r.url);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  localStorage.removeItem(PENDING);
  await world.end();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function ours(url: string): Answer {
  if (url === '/api/auth/pwned-range') return { json: { range: null } };
  if (!hasAccount) return { status: 403, json: { code: 'no_account' } };
  world.session = ANA;
  return { json: { ...signedIn(ANA), codes: CODES } };
}

/** What a page gives to a sign-up and a sign-in; no lock, so they take the one of the app. */
const portsOf = (app: App) => ({
  enter: ((ask, ids) => app.enter(ask, ids)) as App['enter'],
  finishSignOut: () => app.finishSignOut(),
  firebase: firebaseClient(CONFIG, web.fetch),
  state: () => app.signup,
  settings: () => app.settings,
  clock: world.timers.clock,
  locale: () => 'en',
});
const sentTo = (end: string): number =>
  web.sent.filter(({ url }) => (url.split('?')[0] ?? '').endsWith(end)).length;

describe('while a sign-out waits', () => {
  let app: App;
  beforeEach(async () => {
    world.isOnline = false;
    setMarker();
    app = await world.started();
  });
  /** The network is back, and nobody has told the app. */
  const reach = (): void => {
    world.isOnline = true;
    world.before = ({ path }) => (path === '/api/auth/signout' ? { kind: 'ok', body: {} } : null);
  };

  it('a sign-up makes no login, and the same page goes on after it', async () => {
    const signup = new PasswordSignup(portsOf(app));
    const waits = { at: 'stopped', problem: { key: errorKey('signing_out') } };
    expect(await signup.start(INPUT)).toMatchObject(waits);
    expect(web.sent).toEqual([]);

    reach();
    expect(await signup.start(INPUT)).toMatchObject({ at: 'verify', needsPassword: false });
    expect(hasMarker()).toBe(false);
    expect(google.deleted).toEqual([]);
    google.confirm(EMAIL);
    expect(await signup.tapped()).toMatchObject({ at: 'done', codes: CODES });
    await world.quiet();
    expect(app.phase).toBe('ready');
  });

  it('a sign-in does not ask for the password in vain', async () => {
    google.add(EMAIL, PASSWORD, true);
    const signin = new PasswordSignIn(portsOf(app));
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject({ code: 'signing_out' });
    expect(web.sent).toEqual([]);
    reach();
    expect(await signin.signIn(EMAIL, PASSWORD)).toMatchObject({ ok: true });
    await world.quiet();
  });
});

describe('a request of a screen that is told of a sign-out from elsewhere', () => {
  const ask = (): ReturnType<typeof call> =>
    call('POST', '/api/auth/passkey/options', { purpose: 'add' });
  const revoked = { status: 401, json: { code: 'device_revoked' } };

  it('empties the phone', async () => {
    world.session = ANA;
    const app = await world.started();
    await caches.open('receipts');
    web.answer = () => revoked;
    // The answer takes the cookie along, so the next round would only hear that nobody is signed in.
    world.session = null;
    expect(await ask()).toMatchObject({ code: 'device_revoked' });
    await until(() => app.phase === 'ended');
    expect(app.reason).toBe('revoked');
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('empties nothing when somebody has signed in since it was sent', async () => {
    world.session = ANA;
    const app = await world.started();
    let answer: (a: Answer) => void = () => undefined;
    web.answer = () => new Promise((done) => (answer = done));
    const asked = ask();
    await until(() => web.sent.length === 1);
    await app.enter(asks(world, MOM));
    answer(revoked);
    await asked;
    await world.pass(5_000);
    expect(app).toMatchObject({ phase: 'ready', identity: MOM });
  });

  describe('and hears it late, in a tab that has ended', () => {
    /** Two tabs of Ana. The second has asked something, and ends before it has the answer. */
    async function ended(how: string): Promise<() => Promise<void>> {
      world.session = ANA;
      const [one, two] = [await world.started(), await world.started()];
      let answer: (a: Answer) => void = () => undefined;
      web.answer = () => new Promise((done) => (answer = done));
      const asked = ask();
      await until(() => web.sent.length === 1);
      world.before = ({ path }) => {
        if (path !== '/api/auth/signout') return null;
        world.session = null;
        return { kind: 'ok', body: {} };
      };
      if (how === 'the other tab has signed out') await one.signOut(null);
      else {
        world.session = null;
        await deleteDatabase(world.name);
      }
      await until(() => two.phase === 'ended');
      await world.stop(one);
      return async () => {
        answer(revoked);
        await asked;
        // A wipe would say so to every tab before it deletes anything, and the database is gone soon after.
        await new Promise((done) => setTimeout(done, 300));
      };
    }

    it.each(['the other tab has signed out', 'the browser has emptied its storage'])(
      'it leaves the next person and their bills alone, when %s',
      async (how) => {
        const answer = await ended(how);
        const next = await world.started();
        await next.enter(asks(world, MOM));
        await world.quiet();
        await world.network(false);
        await next.create(addBill(1));
        await answer();
        expect([next.phase, next.identity, next.unsent.waiting]).toEqual(['ready', MOM, 1]);
        expect(await next.store.outbox()).toHaveLength(1);
      },
    );

    it('it leaves alone what somebody has begun before they are signed in', async () => {
      const answer = await ended('the other tab has signed out');
      const next = await world.started();
      await next.settings.update(() => ({ language: 'en' }));
      await answer();
      expect(next.phase).toBe('signed_out');
      expect(await next.settings.all()).toMatchObject({ language: 'en' });
    });
  });

  it('is remembered when the app is closed at once, and the next start empties the phone', async () => {
    world.session = ANA;
    const app = await world.started();
    await world.network(false);
    await app.create(addBill(1));
    // The first step of the wipe never ends, so that this page does no more than one that is gone.
    const hangs = vi
      .spyOn(navigator.serviceWorker, 'getRegistrations')
      .mockReturnValue(new Promise(() => undefined));
    world.takes = () => 2 ** 30;
    web.answer = () => revoked;
    world.before = () => problem(401, 'signed_out');
    await ask();
    expect(app.phase).toBe('ending');
    await world.stop(app);
    hangs.mockRestore();
    world.takes = (ms) => ms;
    world.before = () => ({ kind: 'offline' });
    const next = await world.started();
    expect([next.phase, next.identity, next.pending]).toEqual(['signed_out', null, true]);
    expect(await leftovers(world.name)).toEqual([`storage:${PENDING}`]);
    world.before = () => problem(401, 'signed_out');
    await world.network(true);
    await until(() => !next.pending);
    expect(next.phase).toBe('signed_out');
    expect(hasMarker()).toBe(false);
  });

  it('tells no app that is closed', async () => {
    world.session = ANA;
    const app = await world.started();
    await world.stop(app);
    web.answer = () => revoked;
    await ask();
    expect(app.phase).toBe('ready');
    expect(await leftovers(world.name)).toEqual([`database:${world.name}`]);
  });
});

describe('two tabs', () => {
  /** Holds the requests that end so until they are let go. */
  function hold(end: string): () => void {
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((done) => (letGo = done));
    const { answer } = web;
    web.answer = async (r) => {
      const given = await answer(r);
      if ((r.url.split('?')[0] ?? '').endsWith(end)) await held;
      return given;
    };
    return letGo;
  }

  it('never delete a login while the other one signs up with it', async () => {
    const [one, two] = [await world.started(), await world.started()];
    const canceling = new PasswordSignup(portsOf(one));
    const going = new PasswordSignup(portsOf(two));
    await canceling.start(INPUT);
    // One tab hears that the email is not confirmed; then it is, and the other tab goes on.
    const letGo = hold('/token');
    const canceled = canceling.cancel();
    await until(() => sentTo('/token') === 1);
    google.confirm(EMAIL);
    const step = going.tapped(PASSWORD);
    await until(async () => ((await navigator.locks.query()).pending ?? []).length > 0);
    expect(sentTo(':signInWithPassword')).toBe(0);
    expect(sentTo('/api/auth/signup')).toBe(0);
    letGo();
    await canceled;
    expect(google.deleted).toEqual(['uid-1']);
    expect(await step).toMatchObject({ at: 'stopped', problem: { key: errorKey('over') } });
    expect(sentTo('/api/auth/signup')).toBe(0);
  });

  it('never remove a login without an account while the other one signs up with it', async () => {
    const [one, two] = [await world.started(), await world.started()];
    const going = new PasswordSignup(portsOf(two));
    await going.start(INPUT);
    google.confirm(EMAIL);
    hasAccount = false;
    const removing = new PasswordSignIn(portsOf(one));
    expect(await removing.signIn(EMAIL, PASSWORD)).toMatchObject({ next: 'remove' });
    const letGo = hold(':delete');
    const removed = removing.removeLogin();
    await until(() => sentTo(':delete') === 1);
    const step = going.tapped();
    await until(async () => ((await navigator.locks.query()).pending ?? []).length > 0);
    expect(sentTo('/api/auth/signup')).toBe(0);
    letGo();
    expect(await removed).toBeNull();
    expect(await step).toMatchObject({ at: 'stopped', problem: { key: errorKey('over') } });
    expect(sentTo('/api/auth/signup')).toBe(0);
  });

  it.each(['while the server answers', 'before it is sent'])(
    'never lose recovery codes to the other one that empties the phone, begun %s',
    async (when) => {
      const [one, two] = [await world.started(), await world.started()];
      const going = new PasswordSignup(portsOf(two));
      await going.start(INPUT);
      google.confirm(EMAIL);
      // One tab hears late that the session before was ended from elsewhere.
      const empties = (): void => {
        one['heed'](problem(401, 'device_revoked'), one['signIns'], one.identity?.tag ?? null);
        one['endIfRevoked']();
      };
      let goOn = (): void => undefined;
      if (when === 'before it is sent') {
        const held = new Promise<never[]>((done) => (goOn = () => done([])));
        vi.spyOn(navigator.serviceWorker, 'getRegistrations').mockReturnValueOnce(held);
        empties();
      }
      const letGo = hold('/api/auth/signup');
      const step = going.tapped();
      await until(() => sentTo('/api/auth/signup') === 1);
      if (when === 'while the server answers') empties();
      goOn();
      await new Promise((done) => setTimeout(done, 500));
      letGo();
      expect(await step).toMatchObject({ at: 'done', codes: CODES });
      await until(() => one.phase === 'ended');
      await world.quiet();
      // The page still shows its screens, and knows of the codes that nobody has seen.
      expect([two.phase, two.identity, hasMarker()]).toEqual(['ready', ANA, false]);
      expect((await two.settings.all()).codesUnseen).toHaveLength(1);
    },
  );
});
