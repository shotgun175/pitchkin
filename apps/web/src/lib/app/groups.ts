// The list of groups as the first screen shows it.
import {
  awayOf,
  reviewList,
  viewGroups,
  type Away,
  type GroupView,
  type LocalStore,
} from '../sync';

/** One group of the list. */
export type GroupRow = {
  id: string;
  name: string;
  /** How many people are in it; null while its names are not here yet. */
  people: number | null;
  /** Says that something of it waits to be sent, or that the server refused something. */
  mark: 'waiting' | 'refused' | null;
  /** Why it is not in use, although it may still be brought back; null while it is. */
  away: Away | null;
};

/** What the first screen shows of the groups. */
export type GroupsRead = {
  rows: GroupRow[];
  /** Says that the server has said which groups there are, so that no row means no group. */
  isListed: boolean;
  /** How many changes of whoever is here were not sent, by group; also of groups that left the phone. */
  unsent: ReadonlyMap<string, number>;
};

/** The time that an id was made at: the first 48 bits of a UUIDv7. */
const madeAt = (id: string): number => Number.parseInt(id.slice(0, 13).replace('-', ''), 16);

/** Says when something last happened in a group: by the newest row, or by what waits here if that is later. */
async function lastIn(store: LocalStore, { id }: GroupView, queued: number): Promise<number> {
  const [newest] = await store.ops(id, { limit: 1 });
  return Math.max(newest?.created_at ?? madeAt(id), queued);
}

/** Lists every group, the newest activity first and the deleted ones last. */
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
        away: awayOf(view),
      };
      const queued = Math.max(0, ...items.map(({ queuedAt }) => queuedAt));
      return { row, last: await lastIn(store, view, queued) };
    }),
  );
  return rows
    .sort((a, b) => Number(a.row.away !== null) - Number(b.row.away !== null) || b.last - a.last)
    .map(({ row }) => row);
}

/** Counts by group what was not sent of whoever is here. What nobody can say the maker of is told elsewhere. */
async function unsentIn(store: LocalStore): Promise<Map<string, number>> {
  const { mine, nobodys } = await reviewList(store);
  // A guest's change in a group that the phone left is among these: it is theirs again once they are back.
  const maybe = new Set(nobodys.ids);
  const theirs = (await store.outbox()).filter(
    ({ id, reason }) => maybe.has(id) && reason !== 'identity',
  );
  const counts = new Map<string, number>();
  for (const { g } of [...mine, ...theirs]) counts.set(g, (counts.get(g) ?? 0) + 1);
  return counts;
}

/** Reads all that the first screen shows of the groups. */
export const readGroups = async (store: LocalStore): Promise<GroupsRead> => ({
  rows: await groupRows(store),
  isListed: (await store.meta()).listed,
  unsent: await unsentIn(store),
});
