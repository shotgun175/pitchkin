import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { firebaseClient } from '../../../src/lib/auth/firebase';
import { PasswordSignup } from '../../../src/lib/auth/signup';
import { CONFIG, FakeGoogle } from '../../node/auth/google';
import { FakeWeb, type Answer } from '../../node/auth/web';
import { ANA } from '../../node/sync/helpers/phone';
import { signedIn, World } from '../app/tab';
import { databases } from '../db/names';

// Test files run beside each other in one browser and share what it keeps, so these are only used here.
const EMAIL = 'ana.leaks@example.com';
const PASSWORD = 'four words of this file';
const CODES = ['new-code-1', 'new-code-2'];

let world: World;
let web: FakeWeb;
let google: FakeGoogle;
let ours: Answer;
/** The databases that this page has opened, under whatever name. */
let opened: Set<string>;
beforeEach(() => {
  opened = new Set();
  const open = Reflect.get(IDBFactory.prototype, 'open') as IDBFactory['open'];
  vi.spyOn(IDBFactory.prototype, 'open').mockImplementation(function (this: IDBFactory, ...args) {
    opened.add(args[0]);
    return Reflect.apply(open, this, args);
  });
  world = new World();
  world.session = null;
  google = new FakeGoogle();
  web = new FakeWeb().install();
  web.answer = (r) =>
    google.answer(r) ?? (r.url === '/api/auth/pwned-range' ? { json: { range: null } } : ours);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await world.end();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * Reads everything that this page keeps in the browser. The databases of the files beside it are not
 * touched: they hold what those need, and to open one is to stand in its way.
 */
async function everything(): Promise<string> {
  const rows: unknown[] = [
    { ...localStorage },
    { ...sessionStorage },
    document.cookie,
    location.href,
  ];
  for (const name of (await databases()).filter((each) => opened.has(each))) {
    const db = await new Promise<IDBDatabase>((done, fail) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => done(request.result);
      request.onerror = () => fail(request.error ?? new Error('not opened'));
    });
    for (const store of db.objectStoreNames) {
      const request = db.transaction(store).objectStore(store).getAll();
      rows.push(await new Promise((done) => (request.onsuccess = () => done(request.result))));
    }
    db.close();
  }
  for (const name of await caches.keys())
    rows.push((await (await caches.open(name)).keys()).map(({ url }) => url));
  return JSON.stringify(rows);
}

it('a sign-up in the running app leaves no password, token or code in the browser', async () => {
  const app = await world.started();
  const signup = new PasswordSignup({
    enter: (ask, ids) => app.enter(ask, ids),
    firebase: firebaseClient(CONFIG, web.fetch),
    finishSignOut: () => app.finishSignOut(),
    state: () => app.signup,
    settings: () => app.settings,
    clock: world.timers.clock,
    locale: () => 'en',
  });
  const secrets = /four words|refresh:|eyJ|new-code/;
  await signup.start({
    invite: { id: 'invite-1', secret: 'the-secret-of-the-link' },
    name: 'Ana',
    email: EMAIL,
    password: PASSWORD,
  });
  // The look finds what is there.
  expect(await everything()).toContain(EMAIL);
  expect(await everything()).not.toMatch(secrets);

  google.confirm(EMAIL);
  ours = new TypeError('failed');
  expect(await signup.tapped()).toMatchObject({ at: 'verify' });
  expect(app.asking).toBe(true);
  expect(await everything()).toContain('"sent":true');
  expect(await everything()).not.toMatch(secrets);

  // From now on the server knows the phone.
  world.session = ANA;
  ours = { json: { ...signedIn(ANA), codes: CODES } };
  expect(await signup.tapped(PASSWORD)).toMatchObject({ at: 'done', codes: CODES });
  await world.quiet();
  expect([app.phase, app.asking]).toEqual(['ready', false]);
  const after = await everything();
  expect(after).not.toMatch(secrets);
  expect(after).not.toContain(EMAIL);
  expect((await app.settings.all()).codesUnseen).toHaveLength(1);
});
