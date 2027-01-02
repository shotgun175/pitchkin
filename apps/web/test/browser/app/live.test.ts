import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { openDb, type PitchkinDb } from '../../../src/lib/db/schema';
import { DexieStore } from '../../../src/lib/db/store';
import { reviewList } from '../../../src/lib/sync';
import { G, G2, local } from '../../node/sync/helpers/make';
import { deleteDatabase, newName } from '../db/names';
import Live from '../fixtures/Live.svelte';

const open: PitchkinDb[] = [];
const connect = (name: string): PitchkinDb => {
  const db = openDb({ name });
  open.push(db);
  return db;
};
afterEach(async () => {
  const names = new Set(open.map(({ name }) => name));
  for (const db of open.splice(0)) db.close();
  await Promise.all([...names].map(deleteDatabase));
});

it('shows what the store holds, as this tab or another one changes it', async () => {
  const name = newName();
  const [here, there] = [new DexieStore(connect(name)), new DexieStore(connect(name))];
  // It reads one table after another, as the views do.
  const query = vi.fn(() =>
    here.read(async (s) => {
      await reviewList(s);
      return (await s.groups()).length;
    }),
  );
  const screen = await render(Live, { query });
  await expect.element(screen.getByText('ready 0')).toBeVisible();
  await here.commit({ groups: [local(G)] });
  await expect.element(screen.getByText('ready 1')).toBeVisible();
  await there.commit({ groups: [local(G2)] });
  await expect.element(screen.getByText('ready 2')).toBeVisible();
  const asked = query.mock.calls.length;
  await screen.unmount();
  await there.commit({ wipe: 'all' });
  await new Promise((done) => setTimeout(done, 50));
  expect(query).toHaveBeenCalledTimes(asked);
});

it('stays as it was when the database is gone', async () => {
  const db = connect(newName());
  const store = new DexieStore(db);
  await store.commit({ groups: [local(G)] });
  const screen = await render(Live, { query: async () => (await store.groups()).length });
  await expect.element(screen.getByText('ready 1')).toBeVisible();
  await deleteDatabase(db.name);
  await new Promise((done) => setTimeout(done, 50));
  await expect.element(screen.getByText('ready 1')).toBeVisible();
});
