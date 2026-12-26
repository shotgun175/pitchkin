import type { GoneReason, OpRecord, OpResult } from '@pitchkin/engine';
import { entityOf, isWaitingFor, ownerOf } from './outbox';
import type { Identity, OutboxItem, OutboxReason } from './types';

/** An answer that somebody else changed the same thing. */
type Conflict = Extract<OpResult, { code: 'conflict' }>;

/** Why a group left, as a reason of its items. */
const LEFT: ReadonlySet<OutboxReason> = new Set<GoneReason>([
  'purged',
  'signed_out',
  'link_reset',
  'claimed',
  'removed',
  'unknown',
]);

/**
 * The reasons that are over once the group is back on the phone. How it left says nothing of an item then,
 * whatever became of the name the phone had: whoever made it may send it, and the server decides anew. The
 * group may also have been restored meanwhile. An item that is refused again waits until the group has left
 * and come back once more, so it never goes round.
 */
export const OVER_WHEN_BACK: ReadonlySet<OutboxReason> = new Set<OutboxReason>([
  ...LEFT,
  'not_found',
  'group_deleted',
]);

/**
 * What a conflict says about an op whose answer may have been lost: that it landed, that it landed and
 * was taken back since, or that somebody else was first. A conflict that carries `more` does not list
 * every op, so 'conflict' is then no proof that the op did not land.
 */
export function findOwnOp(
  { head, since }: Conflict,
  opId: string,
): 'applied' | 'superseded' | 'conflict' {
  const rows = head === null ? since : [...since, head];
  const own = rows.find(({ op_id }) => op_id === opId);
  if (own === undefined) return 'conflict';
  return rows.some(({ undoes_seq }) => undoes_seq === own.seq) ? 'superseded' : 'applied';
}

/** Says whether an op row is the one a queued item became: its id, its group and its entity. */
const isOwnRow = ({ id, op }: Pick<OutboxItem, 'id' | 'op'>, row: OpRecord): boolean =>
  row.op_id === id && row.group_id === op.g && row.entity_id === entityOf(op);

/** What an answer of the server says that matters to the queue. */
export type Answer = {
  /** The ids of the items that were in the request. */
  sent: ReadonlySet<string>;
  results: readonly OpResult[];
  /** Every op row that came, from any page. */
  rows: readonly OpRecord[];
  gone: ReadonlyMap<string, GoneReason>;
  /** The groups the server lists that the phone did not have until now. */
  back: ReadonlySet<string>;
  /** The phone's name in each group the server lists. */
  seats: ReadonlyMap<string, string>;
  /** The names it had on the phone until this answer. */
  shown: ReadonlyMap<string, string>;
  me: Identity;
};

/** What becomes of the queue. */
export type Settled = {
  put: OutboxItem[];
  del: string[];
  /** The items the server took, each with where its op is, and whether it had it already. */
  landed: { item: OutboxItem; seq: number; rev: number; isReplay: boolean }[];
  /** The groups with an item the server was too busy for. */
  busy: Set<string>;
  /** How many seconds nothing is to be sent, or nothing of a group. */
  pause: { g: string | null; seconds: number }[];
};

/** An item that nobody's name is on after a wipe is nobody's: it stays, and is never sent. */
export const unowned = (items: readonly OutboxItem[]): OutboxItem[] =>
  items.filter(({ by }) => by.tag === null).map((item) => ({ ...item, reason: 'identity' }));

/** The reason a refusal leaves on an item, null when the item still waits for something. */
function reasonOf(result: OpResult, waits: boolean, isListed: boolean): OutboxReason {
  if (result.status === 403) return 'forbidden';
  if (result.status === 404) return waits || isListed ? null : 'not_found';
  // A list that was cut proves nothing: the op may have landed, and the pull tells.
  if (result.status === 409)
    return result.code === 'conflict' && result.more !== 1 ? 'conflict' : null;
  if (result.status !== 422) return null;
  if (result.code === 'name_invalid') return 'name_invalid';
  const { reason } = result;
  return waits && (reason === 'seat_unknown' || reason === 'target_missing') ? null : reason;
}

/**
 * Says whether the server changed who is here behind the back of whoever typed an item that is not this
 * one's: they had no way to know, so it is not given up. It was typed in doubt, or an older ledger gave a
 * guest an earlier name back.
 */
function isUnawares({ by, g, doubt }: OutboxItem, { me, shown }: Answer): boolean {
  const isGuestStill = by.account === null && me.account === null && by.tag === me.tag;
  return doubt === true || (isGuestStill && shown.get(g) === by.seat);
}

/** Goes through the queue with an answer: what landed goes, what was refused is marked, the rest waits. */
export function settle(items: readonly OutboxItem[], answer: Answer): Settled {
  const { sent, rows, gone, back, seats, me } = answer;
  const settled: Settled = { put: [], del: [], landed: [], busy: new Set(), pause: [] };
  const results = new Map(
    answer.results.filter(({ id }) => sent.has(id)).map((result) => [result.id, result]),
  );
  const left = items.filter((item) => {
    const result = results.get(item.id);
    if (result?.status === 200) {
      const { seq, rev, replay } = result;
      settled.landed.push({ item, seq, rev, isReplay: replay !== undefined });
      return false;
    }
    if (rows.some((row) => isOwnRow(item, row))) return false;
    return !(
      result?.status === 409 &&
      result.code === 'conflict' &&
      findOwnOp(result, item.id) !== 'conflict'
    );
  });
  const kept = new Set(left);
  settled.del = items.filter((item) => !kept.has(item)).map(({ id }) => id);

  for (const item of left) {
    const next = { ...item };
    const why = gone.get(item.g);
    const result = results.get(item.id);
    if (item.by.tag === null && item.reason !== 'identity')
      next.by = { ...me, seat: seats.get(item.g) ?? item.by.seat };
    const owner = ownerOf(next, me, seats);
    if (owner === 'other' && isUnawares(item, answer)) {
      delete next.issues;
      delete next.doubt;
      const by = { tag: null, account: null, seat: null };
      settled.put.push({ ...next, by, reason: 'identity' });
      continue;
    }
    if (owner === 'mine') delete next.doubt;
    // Nothing of somebody else's is sent for that, nor of one whose owner cannot be told yet.
    if (back.has(item.g) && OVER_WHEN_BACK.has(item.reason)) next.reason = null;
    // The phone may have been out and in again without losing the group.
    if (item.reason === 'not_found' && seats.has(item.g)) next.reason = null;
    if (why !== undefined) {
      if (item.reason === null || LEFT.has(item.reason)) next.reason = why;
    } else if (result !== undefined) {
      next.reason = reasonOf(result, isWaitingFor(item, left), seats.has(item.g));
      if (result.status === 409 && result.code === 'busy') settled.busy.add(item.g);
      if (result.status === 429)
        settled.pause.push({
          g: result.code === 'daily_cap' ? null : item.g,
          seconds: result.retry_after,
        });
    }
    if (next.reason !== item.reason) delete next.issues;
    if (result?.status === 422 && result.issues !== undefined && next.reason !== null)
      next.issues = result.issues;
    if (JSON.stringify(next) !== JSON.stringify(item)) settled.put.push(next);
  }
  return settled;
}
