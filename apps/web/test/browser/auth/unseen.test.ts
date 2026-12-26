import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lockWithin } from '../../../src/lib/app/lock';
import { CODES_LOCK } from '../../../src/lib/auth/codes';
import { Unseen } from '../../../src/lib/auth/unseen.svelte';
import { PitchkinDb } from '../../../src/lib/db/schema';
import {
  INVITE_LIFE,
  SettingsStore,
  SignupStore,
  type SignupState,
} from '../../../src/lib/db/settings';
import { deleteDatabase, newName } from '../db/names';
import { NOW, ShownApp } from '../fixtures/shown-app.svelte';

let db: PitchkinDb;
let app: ShownApp;
let settings: SettingsStore;
let signup: SignupStore;
let word: Unseen;
const NOTE = { by: 'passkey', invite: 'one', key: 'key', account: 'someone', at: NOW } as const;
const TEXT = { key: 'auth.codes.unseen_passkey' };
const unseen = async (): Promise<number> => (await settings.all()).codesUnseen.length;
const pause = (): Promise<void> => new Promise((done) => setTimeout(done, 100));

beforeEach(async () => {
  db = new PitchkinDb(newName());
  await db.open();
  settings = new SettingsStore(db);
  signup = new SignupStore(db);
  app = new ShownApp(settings);
  word = new Unseen({ app: Object.assign(app, { signup }).asApp });
  await settings.set({ codesUnseen: [NOTE] });
});
afterEach(async () => {
  db.close();
  await deleteDatabase(db.name);
});

describe('the word at the start for who may not have their codes', () => {
  it('is said once, to whom it is about, until it is put away', async () => {
    await word.look();
    expect(word.codes).toMatchObject(TEXT);
    // A page that loads again before anybody has read it says it again.
    const again = new Unseen({ app: app.asApp });
    await again.look();
    expect(again.codes).toMatchObject(TEXT);
    app.identity = { tag: 'tag', account: 'someone else' };
    expect(word.codes).toBeNull();
    app.identity = { tag: 'tag', account: 'someone' };
    word.dismiss();
    expect(word.codes).toBeNull();
    await vi.waitFor(async () => expect(await unseen()).toBe(0));
    const next = new Unseen({ app: app.asApp });
    await next.look();
    expect(next.codes).toBeNull();
  });

  it.each([
    ['a guest', { identity: { tag: 'tag', account: null } }],
    ['nobody', { phase: 'signed_out', identity: null }],
    ['somebody else', { identity: { tag: 'tag', account: 'someone else' } }],
  ] as const)('is not said to %s, and is kept', async (_who, state) => {
    Object.assign(app, state);
    await word.look();
    expect(word.codes).toBeNull();
    expect(await unseen()).toBe(1);
  });

  it('is left to the screen for the sign-in when somebody signs in later', async () => {
    Object.assign(app, { phase: 'signed_out', identity: null });
    await word.look();
    Object.assign(app, { phase: 'ready', identity: { tag: 'tag', account: 'someone' } });
    await word.look();
    expect(word.codes).toBeNull();
    expect(await unseen()).toBe(1);
  });

  it('waits while another tab has the codes on its screen, and says nothing when they were saved', async () => {
    const letGo = await lockWithin(CODES_LOCK, 1_000);
    const looks = word.look();
    await pause();
    expect(word.codes).toBeNull();
    expect(await unseen()).toBe(1);
    await settings.set({ codesUnseen: [] });
    letGo?.();
    await looks;
    expect(word.codes).toBeNull();
  });

  it('is said when that tab was closed before', async () => {
    const letGo = await lockWithin(CODES_LOCK, 1_000);
    const looks = word.look();
    letGo?.();
    await looks;
    expect(word.codes).toMatchObject(TEXT);
  });

  it('breaks nothing when the phone does not answer', async () => {
    db.close();
    await word.look();
    expect(word.codes).toBeNull();
  });
});

describe('a sign-up that waits on the phone', () => {
  const begun: SignupState = {
    ...{ invite: { id: 'one', secret: 's' }, name: 'Lee', email: 'lee@example.com', uid: 'uid' },
    ...{ step: 'verify', made: true, sent: false, startedAt: NOW - INVITE_LIFE + 1 },
  };

  it('is there for as long as its invite, and is deleted at the first start after that', async () => {
    Object.assign(app, { phase: 'signed_out', identity: null });
    await signup.put(begun);
    await word.look();
    expect(await signup.peek(NOW)).toEqual(begun);
    // To look at it for a banner writes nothing.
    expect(await signup.peek(NOW + 1)).toBeNull();
    expect(await db.signup.count()).toBe(1);
    app.time = NOW + 1;
    await new Unseen({ app: app.asApp }).look();
    expect(await db.signup.count()).toBe(0);
  });
});
