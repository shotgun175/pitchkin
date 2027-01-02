import type { SettingsStore } from '../db/settings';
import type { DexieStore } from '../db/store';
import {
  reviewList,
  type OutboxItem,
  type ReviewList,
  type SyncMeta,
  type SyncOutcome,
} from '../sync';
import { goneAfter, type Left } from './gone';

/** What the app reads from the store at one time. */
export type Look = {
  /** Its place among all of them, so that a slow one does not win. */
  n: number;
  meta: SyncMeta;
  review: ReviewList;
  items: OutboxItem[];
  /** The names of the groups on the phone. */
  names: ReadonlyMap<string, string>;
};

/** Reads all that the app shows of itself, in one transaction. */
export const readLook = (store: DexieStore, n: number): Promise<Look> =>
  store.read(async (inside) => ({
    n,
    meta: await inside.meta(),
    review: await reviewList(inside),
    items: await inside.outbox(),
    names: new Map((await inside.groups()).map(({ id, member }) => [id, member.name])),
  }));

/**
 * Remembers the groups that left the phone between two looks, for whoever is here.
 *
 * @param settings Where the list is.
 * @param before What was there before.
 * @param after What is there now.
 * @param gone Why some groups left, as far as the server said so.
 * @param now The time.
 */
export async function keepGone(
  settings: SettingsStore,
  before: Look,
  after: Look,
  gone: SyncOutcome['gone'],
  now: number,
): Promise<void> {
  const known: Omit<Left, 'list' | 'owner'> = {
    before: { identity: before.meta.identity, names: before.names },
    me: after.meta.identity,
    gone: new Map(gone.map(({ g, why }) => [g, why])),
    here: new Set(after.names.keys()),
    items: after.items,
    now,
  };
  const { goneGroups, goneOf } = await settings.all();
  const next = goneAfter({ ...known, list: goneGroups, owner: goneOf });
  // Most rounds change nothing, and then nothing is written.
  if (JSON.stringify(next) === JSON.stringify({ goneGroups, goneOf })) return;
  await settings.update((s) => goneAfter({ ...known, list: s.goneGroups, owner: s.goneOf }));
}
