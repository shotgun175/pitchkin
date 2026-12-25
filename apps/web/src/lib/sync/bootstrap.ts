import {
  foldFromHeads,
  type BootstrapReply,
  type GroupState,
  type OpRecord,
} from '@pitchkin/engine';
import { cleaned, cleanedCache, cleanedSeat, entityRow, foldAll, redactionsIn } from './apply';
import type { Commit, LocalGroup, LocalStore } from './types';

/** Where the page after what is stored starts: null for the first. */
export const afterOf = ({ loading }: LocalGroup): string | null =>
  loading === '' ? null : loading;

/** The path of the page a group needs next. */
export function pagePath(local: LocalGroup): string {
  const after = afterOf(local);
  return `/api/groups/${local.id}/bootstrap${after === null ? '' : `?after=${after}`}`;
}

/** Every op row on a page. */
export const rowsOn = ({ ops, first }: BootstrapReply): OpRecord[] =>
  first === null ? ops : [first.group, ...first.recent, ...ops];

/**
 * What a page of a load changes. Its rows take the place of the stored ones in its range of ids,
 * whatever those were: after a restore a stored row with a higher seq belongs to a change that is lost.
 * A page is read after every pull the phone has applied, so it is never the older one. Null for a page
 * that is not the one asked for. A page of another epoch than the first starts the load over.
 */
export async function loadPage(
  store: LocalStore,
  local: LocalGroup,
  page: BootstrapReply,
): Promise<Commit | null> {
  const { id: g } = local;
  const after = afterOf(local);
  const { first, head_seq: head, epoch, after: next } = page;
  if (page.g !== g || (after === null) !== (first !== null)) return null;
  if (next !== null && after !== null && next <= after) return null;
  if (first === null && epoch !== local.epoch) return { groups: [{ ...local, loading: '' }] };

  // The seqs after a restore are given out again, so an old redaction could hit a new op.
  const known = epoch === local.epoch ? local.redactions : [];
  const none = { headSeq: 0, group: null, seats: [], entities: [] };
  const fold = foldFromHeads(g, { ...none, redactions: known });
  const recent = first?.recent ?? [];
  const events = recent.filter(({ entity_kind }) => entity_kind === 'event');
  if (!foldAll(fold, [...events, ...page.ops, ...(first === null ? [] : [first.group])]))
    return null;
  if (recent.some(({ group_id }) => group_id !== g)) return null;

  const entities = [...fold.entities].map(([id, head]) => entityRow(g, id, head));
  const covered = { g, after, upTo: next, keep: entities.map(({ id }) => id) };
  const redactions = redactionsIn(fold);
  const sums = next === null ? 'loaded' : local.sums;
  const loaded: LocalGroup = { ...local, loading: next, sums, redactions };
  if (first === null) return { groups: [loaded], entities, dropEntities: [covered] };

  const { balances } = first;
  const { state, rev, seq } = first.group;
  const lowest = recent.reduce((low, { seq: at }) => Math.min(low, at), head + 1);
  // What a gap leaves behind may hold text that a redaction in the gap took out, and at a new epoch
  // none of it happened.
  const below =
    epoch !== local.epoch ? Number.MAX_SAFE_INTEGER : lowest > local.cursor + 1 ? lowest : 0;
  const cache = below > 0 ? [] : await cleanedCache(store, fold, events);
  return {
    groups: [
      {
        ...loaded,
        member: { ...local.member, head_seq: head, epoch, balances },
        cursor: head,
        epoch,
        group: state as GroupState,
        groupAt: { rev, seq },
      },
    ],
    seats: [{ g, rows: first.seats.map((seat) => cleanedSeat(fold, seat)) }],
    entities,
    dropEntities: [covered],
    dropOps: [{ g, below }],
    dropFiles: [...fold.purgedFiles],
    ops: [...cache, ...recent.map((row) => cleaned(fold, row))],
  };
}
