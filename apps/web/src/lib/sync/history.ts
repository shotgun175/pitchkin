import { foldFromHeads, type HistoryReply, type OpRecord } from '@pitchkin/engine';
import { cleaned, cleanedCache, foldAll, redactionsIn } from './apply';
import type { Commit, LocalGroup, LocalStore } from './types';

/** How many cached ops are read at a time. */
const ROWS = 200;

/**
 * The lowest seq of the unbroken run of cached ops down from the group's cursor, the cursor plus 1 when
 * its own op is not there. Below it the next older page belongs, also when older ops are cached.
 */
export async function lowestCached(store: LocalStore, { id, cursor }: LocalGroup): Promise<number> {
  let lowest = cursor + 1;
  for (;;) {
    const rows = await store.ops(id, { before: lowest, limit: ROWS });
    for (const { seq } of rows) {
      if (seq !== lowest - 1) return lowest;
      lowest = seq;
    }
    if (rows.length < ROWS) return lowest;
  }
}

/** The path of the page of ops before a seq. */
export const historyPath = (g: string, before: number): string =>
  `/api/groups/${g}/history?before=${before}`;

/**
 * What a page of older ops changes: only the ones that join on to what the phone has are stored, each
 * without what a redaction took out of it. Null for a page with an op of another group.
 */
export async function olderPage(
  store: LocalStore,
  local: LocalGroup,
  before: number,
  { ops, more }: HistoryReply,
): Promise<{ commit: Commit; more: boolean } | null> {
  const { id: g, redactions } = local;
  if (ops.some(({ group_id }) => group_id !== g)) return null;
  const gap = ops.findIndex(({ seq }, index) => seq !== before - 1 - index);
  const joined: OpRecord[] = gap < 0 ? ops : ops.slice(0, gap);
  const none = { headSeq: 0, group: null, seats: [], entities: [] };
  const fold = foldFromHeads(g, { ...none, redactions });
  const events = joined.filter(({ entity_kind }) => entity_kind === 'event');
  if (!foldAll(fold, events)) return null;
  return {
    commit: {
      groups: [{ ...local, redactions: redactionsIn(fold) }],
      ops: [
        ...(await cleanedCache(store, fold, events)),
        ...joined.map((row) => cleaned(fold, row)),
      ],
    },
    more: (more || gap >= 0) && before - joined.length > 1,
  };
}
