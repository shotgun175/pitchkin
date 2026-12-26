import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { lockWithin } from '../../../src/lib/app/lock';
import { CODES_LOCK } from '../../../src/lib/auth/codes';
import { Unseen } from '../../../src/lib/auth/unseen.svelte';
import { PitchkinDb } from '../../../src/lib/db/schema';
import { SettingsStore, SignupStore } from '../../../src/lib/db/settings';
import { deleteDatabase, newName } from '../db/names';
import { NOW, ShownApp } from '../fixtures/shown-app.svelte';

// A browser loads a file once for a whole page, so this start has a test file of its own.
const { load } = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('../../../src/lib/auth/unseen-part', () => ({
  // The browser reads this while it loads the file, so the import itself fails.
  get unseenCodes(): never {
    load();
    throw new Error('no file');
  },
}));

let db: PitchkinDb;
beforeEach(async () => {
  db = new PitchkinDb(newName());
  await db.open();
});
afterEach(async () => {
  db.close();
  await deleteDatabase(db.name);
});

it('the word for lost codes is kept for the next start when the file for it does not load', async () => {
  const settings = new SettingsStore(db);
  const app = Object.assign(new ShownApp(settings), { signup: new SignupStore(db) });
  const note = { by: 'passkey', invite: 'one', key: 'key', account: 'someone', at: NOW } as const;
  await settings.set({ codesUnseen: [note] });
  const word = new Unseen({ app: app.asApp });
  await word.look();
  expect(load).toHaveBeenCalled();
  expect(word.codes).toBeNull();
  expect((await settings.all()).codesUnseen).toEqual([note]);
  // It holds nothing that another tab waits for.
  const letGo = await lockWithin(CODES_LOCK, 1_000);
  expect(letGo).not.toBeNull();
  letGo?.();
});
