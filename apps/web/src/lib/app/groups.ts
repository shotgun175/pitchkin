// The list of groups as the first screen shows it.
import { reviewList, viewGroups, type GroupView, type LocalStore } from '../sync';

/** One group of the list. */
export type GroupRow = {
  id: string;
  name: string;
  /** How many people are in it; null while its names are not here yet. */
  people: number | null;
  /** Says that something of it waits to be sent, or that the server refused something. */
  mark: 'waiting' | 'refused' | null;
  /** Says that it was deleted, and may still be brought back. */
  isAway: boolean;
};

/** The time that an id was made at: the first 48 bits of a UUIDv7. */
const madeAt = (id: string): number => Number.parseInt(id.slice(0, 13).replace('-', ''), 16);

/** Says when something last happened in a group: by the newest row, or by what waits here if that is later. */
async function lastIn(store: LocalStore, { id }: GroupView, queued: number): Promise<number> {
  const [newest] = await store.ops(id, { limit: 1 });
  return Math.max(newest?.created_at ?? madeAt(id), queued);
}

/** Lists every group, the newest activity first and those that were put away last. */
export async function groupRows(store: LocalStore): Promise<GroupRow[]> {
  const [views, { mine }] = await Promise.all([viewGroups(store), reviewList(store)]);
  const rows = await Promise.all(
    views.map(async (view) => {
      const items = mine.filter(({ g }) => g === view.id);
      const { member, group, seats } = view;
      const row: GroupRow = {
        id: view.id,
        name: group?.name ?? member.name,
        people: group === null ? null : seats.filter(({ st }) => st === 'active').length,
        // A change of something that is here already has no row of its own, so the queue itself is asked.
        mark: items.some(({ reason }) => reason !== null)
          ? 'refused'
          : items.length > 0
            ? 'waiting'
            : null,
        isAway: member.deleted_at !== null || group?.del === 1,
      };
      const queued = Math.max(0, ...items.map(({ queuedAt }) => queuedAt));
      return { row, last: await lastIn(store, view, queued) };
    }),
  );
  return rows
    .sort((a, b) => Number(a.row.isAway) - Number(b.row.isAway) || b.last - a.last)
    .map(({ row }) => row);
}
