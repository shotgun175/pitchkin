import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { peekSetting, peekTag } from '../../../src/lib/db/peek';
import { DB_NAME, openDb, type PitchkinDb } from '../../../src/lib/db/schema';
import {
  DEFAULTS,
  SettingsStore,
  SignupStore,
  type SignupState,
} from '../../../src/lib/db/settings';
import { DexieStore } from '../../../src/lib/db/store';
import { databases, deleteDatabase } from './names';

const DAY = 86_400_000;
let db: PitchkinDb | null = null;
/** Opens the database of the app. */
const connect = (): PitchkinDb => (db = openDb());
afterEach(async () => {
  db?.close();
  await deleteDatabase(DB_NAME);
});

describe('the settings', () => {
  it('has its defaults until something is set', async () => {
    expect(await new SettingsStore(connect()).all()).toEqual({
      theme: 'system',
      language: 'auto',
      notices: 'unasked',
      installHiddenAt: null,
      hiddenNotices: [],
      goneGroups: [],
      goneOf: null,
      pushFor: null,
      codesUnseen: [],
      codesAsked: null,
      keepAsked: false,
    });
  });

  it('changes what is given and nothing else', async () => {
    const settings = new SettingsStore(connect());
    await settings.set({ theme: 'dark', hiddenNotices: ['a'] });
    await settings.set({ notices: 'on' });
    const all = { ...DEFAULTS, theme: 'dark', hiddenNotices: ['a'], notices: 'on' };
    expect(await settings.all()).toEqual(all);
    db?.close();
    expect(await new SettingsStore(connect()).all()).toEqual(all);
  });

  it('gives defaults that nobody can spoil', async () => {
    const settings = new SettingsStore(connect());
    (await settings.all()).hiddenNotices.push('a');
    expect((await settings.all()).hiddenNotices).toEqual([]);
  });

  it.each([true, false, null, 'a', { by: 'passkey' }])(
    'reads %j in the place of the unseen codes as none',
    async (value) => {
      const settings = new SettingsStore(connect());
      await db?.settings.put({ key: 'codesUnseen', value });
      expect((await settings.all()).codesUnseen).toEqual([]);
      await settings.update(({ codesUnseen }) => {
        expect(codesUnseen).toEqual([]);
        return {};
      });
    },
  );

  it('works out a change from what is there, so that no tab writes over another', async () => {
    const [here, there] = [new SettingsStore(connect()), new SettingsStore(openDb())];
    const add =
      (id: string) =>
      ({ hiddenNotices }: { hiddenNotices: string[] }) => ({
        hiddenNotices: [...hiddenNotices, id],
      });
    await Promise.all([here.update(add('a')), there.update(add('b')), here.update(add('c'))]);
    expect((await here.all()).hiddenNotices.toSorted()).toEqual(['a', 'b', 'c']);
  });
});

describe('a look at one setting without Dexie', () => {
  it('gives the default where there is no database, and makes none', async () => {
    expect(await peekSetting('theme')).toBe('system');
    expect(await peekSetting('hiddenNotices')).toEqual([]);
    expect(await databases()).not.toContain(DB_NAME);
  });

  it('gives what is set, and the default of what is not', async () => {
    await new SettingsStore(connect()).set({ language: 'en-XA' });
    const closed = vi.spyOn(IDBDatabase.prototype, 'close');
    expect(await peekSetting('language')).toBe('en-XA');
    // It keeps no connection, which could be in the way of an upgrade.
    expect(closed).toHaveBeenCalledTimes(1);
    closed.mockRestore();
    expect(await peekSetting('notices')).toBe('unasked');
  });

  it('gives the default when the database has no such table', async () => {
    await new Promise((done) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onsuccess = () => {
        request.result.close();
        done(null);
      };
    });
    expect(await peekSetting('theme')).toBe('system');
  });

  it('gives the default when the browser does not answer', async () => {
    const real = indexedDB.open.bind(indexedDB);
    indexedDB.open = () => ({}) as IDBOpenDBRequest;
    try {
      expect(await peekSetting('theme')).toBe('system');
    } finally {
      indexedDB.open = real;
    }
  });

  it('gives the default when the browser refuses to open anything', async () => {
    const real = indexedDB.open.bind(indexedDB);
    indexedDB.open = () => {
      throw new DOMException('not allowed', 'SecurityError');
    };
    try {
      expect(await peekSetting('theme')).toBe('system');
    } finally {
      indexedDB.open = real;
    }
  });
});

describe('a look at who is here without Dexie', () => {
  const me = { tag: 'tag-of-phone-one', account: null };

  it('gives the tag of the device, and nothing where nobody is', async () => {
    const store = new DexieStore(connect());
    expect(await peekTag(DB_NAME)).toBeNull();
    await store.commit({ meta: { discarded: 1 } });
    expect(await peekTag(DB_NAME)).toBeNull();
    await store.commit({ meta: { identity: me } });
    expect(await peekTag(DB_NAME)).toBe(me.tag);
    await store.commit({ meta: { identity: null } });
    expect(await peekTag(DB_NAME)).toBeNull();
  });

  it('gives nothing where there is no database, and makes none', async () => {
    expect(await peekTag(DB_NAME)).toBeNull();
    expect(await databases()).not.toContain(DB_NAME);
  });

  it('waits for a phone that is slow, because on this depends what is deleted', async () => {
    await new DexieStore(connect()).commit({ meta: { identity: me } });
    const real = indexedDB.open.bind(indexedDB);
    vi.spyOn(indexedDB, 'open').mockImplementation((name) => {
      const late = {} as IDBOpenDBRequest;
      setTimeout(() => {
        const request = real(name);
        request.onsuccess = () => {
          Object.assign(late, { result: request.result });
          late.onsuccess?.(new Event('success'));
        };
      }, 1_500);
      return late;
    });
    expect(await peekTag(DB_NAME)).toBe(me.tag);
    vi.restoreAllMocks();
  });
});

describe('a sign-up that is under way', () => {
  const state: SignupState = {
    invite: { id: 'i'.repeat(22), secret: 's'.repeat(43) },
    name: 'Ana',
    email: 'ana@example.com',
    uid: 'uid',
    step: 'verify',
    made: true,
    sent: false,
    startedAt: TEST_EPOCH,
  };

  it('is kept until it is cleared', async () => {
    const signup = new SignupStore(connect());
    expect(await signup.get(TEST_EPOCH)).toBeNull();
    await signup.put(state);
    await signup.put({ ...state, sent: true });
    expect(await signup.get(TEST_EPOCH + 14 * DAY - 1)).toEqual({ ...state, sent: true });
    await signup.clear();
    expect(await signup.get(TEST_EPOCH)).toBeNull();
  });

  it('is gone after 14 days, from the disk too', async () => {
    const signup = new SignupStore(connect());
    await signup.put(state);
    expect(await signup.get(TEST_EPOCH + 14 * DAY + 1)).toBeNull();
    expect(await signup.get(TEST_EPOCH)).toBeNull();
  });
});
