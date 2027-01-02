// Reads the feed from what the phone has. The phone keeps only the newest changes of a group, so the feed
// ends where one of the groups has a gap: a line from below it would stand there as if nothing were missing.
import type { OpRecord } from '@pitchkin/engine';
import type { LocalGroup, LocalStore } from '../sync';
import { accountLines, groupLines, mergeFeed, type FeedLine } from './feed';

/** A part of the feed, the newest line first. */
export type FeedPage = {
  lines: FeedLine[];
  /** What each group on the phone is called. */
  titles: ReadonlyMap<string, string>;
  /** The groups whose older changes only the server has, and without which the next lines cannot be told. */
  ask: string[];
  /** Whether there is more, on the phone or on the server. */
  hasMore: boolean;
  /**
   * Says that the server has said which groups there are, and each is loaded at least in part, so that no
   * line means that nothing happened.
   */
  isListed: boolean;
};

/** The newest rows of a group, one by one without a hole, as many as so many lines can need. */
async function newestRows(
  store: LocalStore,
  { id, cursor }: LocalGroup,
  count: number,
): Promise<OpRecord[]> {
  // Two of the first three rows have no line, and neither has every second one while guests join.
  const rows = await store.ops(id, { before: cursor + 1, limit: 2 * count + 2 });
  const hole = rows.findIndex(({ seq }, index) => seq !== cursor - index);
  return hole < 0 ? rows : rows.slice(0, hole);
}

/**
 * Reads the first lines of the feed.
 *
 * @param store The phone's copy, best at one moment: see `DexieStore.read`.
 * @param count How many lines.
 * @param left The groups of which the server gives nothing any more.
 */
export async function readFeed(
  store: LocalStore,
  count: number,
  left: readonly string[],
): Promise<FeedPage> {
  const [{ identity, listed }, groups] = await Promise.all([store.meta(), store.groups()]);
  const titles = new Map(groups.map(({ id, group, member }) => [id, group?.name ?? member.name]));
  const parts = await Promise.all(
    groups.map(async (group) => {
      const [rows, seats] = await Promise.all([
        newestRows(store, group, count),
        store.seats(group.id),
      ]);
      const names = new Map(seats.map(({ id, name }) => [id, name]));
      const last = rows.at(-1);
      const isWhole = group.cursor === 0 || last?.seq === 1 || left.includes(group.id);
      return {
        id: group.id,
        lines: groupLines(rows, names, titles.get(group.id) ?? ''),
        // Whatever is not here yet is older than this.
        end: isWhole ? -Infinity : (last?.created_at ?? Infinity),
      };
    }),
  );
  const isAccount = identity !== null && identity.account !== null;
  const events = isAccount ? await store.events({ limit: count + 1 }) : [];
  const all = mergeFeed(...parts.map(({ lines }) => lines), accountLines(events, titles));
  const oldest = all[count - 1]?.at ?? -Infinity;
  const open = parts.filter(({ end }) => end > oldest);
  const from = Math.max(-Infinity, ...open.map(({ end }) => end));
  return {
    lines: all.filter(({ at }) => at >= from).slice(0, count),
    titles,
    ask: open.map(({ id }) => id),
    hasMore: all.length > count || parts.some(({ end }) => end > -Infinity),
    isListed: listed && groups.every(({ cursor }) => cursor > 0),
  };
}
