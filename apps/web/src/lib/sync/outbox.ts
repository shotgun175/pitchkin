import { isObject, SYNC_LIMITS, syncWeight, utf8Length, type PhoneOp } from '@pitchkin/engine';
import type { Identity, LocalStore, OutboxItem, OutboxReason } from './types';

/** What one request may hold: ops, their weight, the names on their bills, and their bytes. */
type BatchLimits = { ops: number; weight: number; seats: number; bytes: number };

/** The limits of a request, with room beside the ops for the cursors of 500 groups. */
export const BATCH_LIMITS: Readonly<BatchLimits> = Object.freeze({
  ops: SYNC_LIMITS.ops,
  weight: SYNC_LIMITS.weight,
  seats: SYNC_LIMITS.seats,
  bytes: 480_000,
});

const DAY_MS = 86_400_000;

/** Thrown for an op that may not wait in the queue; the message is a code, never what was typed. */
export class QueueError extends Error {
  /** Creates the error. */
  constructor(code: 'not_a_create' | 'comment_on_itself') {
    super(code);
    this.name = 'QueueError';
  }
}

/** The state an op brings, if it brings one. */
const stateOf = (op: PhoneOp): unknown => ('s' in op ? op.s : null);

/** The id of what an op makes or changes; the ops of a group and of its link change the group. */
export const entityOf = (op: PhoneOp): string => ('e' in op ? op.e : op.g);

/** Says whether an op makes something new, which is all that may be made without a connection. */
function isCreate(op: PhoneOp): boolean {
  if (op.k === 'expense.put') return op.b === 0;
  return op.k === 'group.create' || op.k === 'seat.add' || op.k === 'comment.add';
}

/** How many names an op puts on a bill. */
function namesOn(op: PhoneOp): number {
  const state = stateOf(op);
  const owed = isObject(state) ? state['owed'] : null;
  return isObject(owed) ? Object.keys(owed).length : 0;
}

/**
 * The queued items that have to land before one of them: the new group it is in, a new person a bill
 * names anywhere, and the new bill a comment is on. An id is looked for in quotes in the bill's text,
 * so no field that names a person can be forgotten.
 */
function needsOf(item: OutboxItem, items: readonly OutboxItem[]): OutboxItem[] {
  const { op, g } = item;
  if (op.k === 'group.create') return [];
  const text = op.k === 'expense.put' ? JSON.stringify(op.s) : '';
  const on = op.k === 'comment.add' && isObject(op.s) ? op.s['on'] : null;
  return items.filter((other) => {
    if (other.g !== g || other === item) return false;
    if (other.op.k === 'group.create') return true;
    if (other.op.k === 'seat.add') return text.includes(JSON.stringify(other.op.e));
    return other.op.k === 'expense.put' && other.op.e === on;
  });
}

/** Says whether something an item needs is still in the queue. */
export const isWaitingFor = (item: OutboxItem, items: readonly OutboxItem[]): boolean =>
  needsOf(item, items).length > 0;

/**
 * Whose an item is for the session that is here now: its own, somebody else's, or not to be said yet.
 * An account's item belongs to the account on any device. A guest's belongs to the name it was made
 * under, and until the phone is back in the group nobody can say whether that is the one who is here.
 * Without such a name it is the guest's while the device is a guest's: an account may be somebody else.
 */
export function ownerOf(
  item: OutboxItem,
  me: Identity,
  seats: ReadonlyMap<string, string>,
): 'mine' | 'other' | 'unknown' {
  const { by, op, reason, g } = item;
  if (by.tag === null) return reason === 'identity' ? 'unknown' : 'mine';
  const sameDevice = by.tag === me.tag;
  if (by.account !== null) {
    if (by.account === me.account) return 'mine';
    // Only an older ledger takes a device's account away. Whoever it was may sign in to it again.
    return sameDevice && me.account === null ? 'unknown' : 'other';
  }
  if (me.account !== null && !sameDevice) return 'other';
  const seat = seats.get(g);
  const isStillGuest = sameDevice && me.account === null;
  // Only the server can say that a guest starts no group, and the person has to see that it did.
  if (seat === undefined) return isStillGuest && op.k === 'group.create' ? 'mine' : 'unknown';
  if (seat === by.seat || (by.seat === null && isStillGuest)) return 'mine';
  return by.seat === null && sameDevice ? 'unknown' : 'other';
}

/** The queue, and who is here to see it, with the name the phone has in each of its groups. */
export type Seen = {
  items: readonly OutboxItem[];
  me: Identity | null;
  seats: ReadonlyMap<string, string>;
};

/**
 * Says whether the app may show an item: whoever is here made it. What a guest put in a group of their
 * own goes with that group for as long as the same guest is here, also when the server refused it.
 */
export function isShown(item: OutboxItem, { items, me, seats }: Seen): boolean {
  if (me === null) return item.by.tag === null && item.reason !== 'identity';
  const owner = ownerOf(item, me, seats);
  if (owner !== 'unknown') return owner === 'mine';
  // The one who started it can only be the same guest.
  return items.some(
    (other) =>
      other.op.k === 'group.create' && other.g === item.g && ownerOf(other, me, seats) === 'mine',
  );
}

/**
 * Says whether nobody can tell whose an item is, or not yet: it cannot be sent, is on no screen, and
 * must not be given up in silence. An account that signs in where a guest was may be somebody else.
 */
export function isNobodys(item: OutboxItem, seen: Seen): boolean {
  const { me, seats } = seen;
  if (me === null) return item.reason === 'identity';
  return ownerOf(item, me, seats) === 'unknown' && !isShown(item, seen);
}

/**
 * Reads the queue and who is here. The queue comes first, and a view reads the rows after it: a change
 * that lands meanwhile is seen in both places, where the server's row counts, and never in neither.
 */
export async function readSeen(store: LocalStore): Promise<Seen> {
  const items = await store.outbox();
  const { identity } = await store.meta();
  const seats = new Map((await store.groups()).map(({ id, member }) => [id, member.seat]));
  return { items, me: identity, seats };
}

/**
 * Puts a change made on this phone in the queue. It works without a connection, so only new things may
 * be queued. The local copy stays as it is: views lay the queue over it. Whoever calls this holds the
 * lock of the outbox, so that two tabs never take one place.
 *
 * A round may take a group off the phone while somebody types in it, and who was here with it. Then
 * nobody can say whose the change is: it stays, but is never sent as that of the next one who comes.
 * While an answer that says who is here is missing, the change is in doubt until the next one.
 */
export async function enqueue(store: LocalStore, op: PhoneOp, now: number): Promise<OutboxItem> {
  if (!isCreate(op)) throw new QueueError('not_a_create');
  if (op.k === 'comment.add' && isObject(op.s) && op.s['on'] === op.e)
    throw new QueueError('comment_on_itself');
  const items = await store.outbox();
  const there = items.find(({ id }) => id === op.id);
  if (there !== undefined) return there;

  const { identity, wiped, asked } = await store.meta();
  const group = await store.group(op.g);
  const making = [...items.map((item) => item.op), op].find(
    (other) => other.k === 'group.create' && other.g === op.g,
  );
  const seat = group?.member.seat ?? (making?.k === 'group.create' ? making.create.seat.id : null);
  const isNameless = identity === null ? wiped : identity.account === null && making === undefined;
  const isNobodys = group === null && isNameless;
  const item: OutboxItem = {
    id: op.id,
    n: items.reduce((last, { n }) => Math.max(last, n), 0) + 1,
    g: op.g,
    op,
    weight: syncWeight(stateOf(op)),
    by: {
      tag: isNobodys ? null : (identity?.tag ?? null),
      account: identity?.account ?? null,
      seat,
    },
    queuedAt: now,
    tries: 0,
    reason: isNobodys ? 'identity' : null,
    ...(asked && !isNobodys ? { doubt: true } : {}),
  };
  await store.commit({ outboxPut: [item] });
  return item;
}

/**
 * The items the next request takes, in the order they were made, and those that belong to somebody
 * else and are given up. `seats` holds the name the phone has in each of its groups. It stops at the
 * first item that does not fit, so nothing overtakes what was made before it; an item that is over a
 * limit by itself goes alone. What was refused stays, and so does whatever needs it. What is in doubt
 * neither goes nor is given up before an answer has settled whose it is.
 */
export function nextBatch(
  items: OutboxItem[],
  me: Identity,
  seats: ReadonlyMap<string, string>,
  limits: BatchLimits,
): { send: OutboxItem[]; discard: OutboxItem[] } {
  const queue = [...items].sort((a, b) => a.n - b.n);
  const owners = new Map(queue.map((item) => [item, ownerOf(item, me, seats)]));
  const discard = queue.filter((item) => owners.get(item) === 'other' && item.doubt !== true);
  const send: OutboxItem[] = [];
  const taken = new Set<string>();
  // The list's opening bracket; after each op comes a comma or the closing one.
  const left = { ...limits, bytes: limits.bytes - 1 };
  for (const item of queue) {
    const { id, g, op, reason, weight } = item;
    if (owners.get(item) !== 'mine' || reason !== null || item.doubt === true) continue;
    const entity = `${g}/${entityOf(op)}`;
    if (taken.has(id) || taken.has(entity)) continue;
    if (needsOf(item, queue).some((other) => !send.includes(other))) continue;
    left.ops -= 1;
    left.weight -= weight;
    left.seats -= namesOn(op);
    left.bytes -= utf8Length(JSON.stringify(op)) + 1;
    if (send.length > 0 && Object.values(left).some((room) => room < 0)) break;
    send.push(item);
    taken.add(id).add(entity);
  }
  return { send, discard };
}

/** What was taken out of the queue. */
export type Dropped = {
  dropped: number;
  /** The ids of those that were sent before: the server may have them, or get them any moment. */
  mayHaveLanded: string[];
};

/** Finds everything in the queue that cannot land without an item, however many steps away; not the item itself. */
export function dependentsOf(items: readonly OutboxItem[], id: string): OutboxItem[] {
  const found = new Set(items.filter((item) => item.id === id));
  for (let before = -1; before !== found.size;) {
    before = found.size;
    for (const item of items)
      if (needsOf(item, items).some((other) => found.has(other))) found.add(item);
  }
  return items.filter((item) => item.id !== id && found.has(item));
}

/**
 * Takes an item out of the queue with everything that cannot land without it. One that was sent before,
 * or is on its way, may have landed: then taking it out of the queue does not undo it, and it comes back
 * with the next pull. The app may not call such a one deleted. Whoever calls this holds the lock of the
 * outbox.
 */
export async function dropQueued(store: LocalStore, id: string): Promise<Dropped> {
  const items = await store.outbox();
  const gone = [...items.filter((item) => item.id === id), ...dependentsOf(items, id)];
  if (gone.length > 0) await store.commit({ outboxDel: gone.map((item) => item.id) });
  const sent = gone.filter(({ tries }) => tries > 0);
  return { dropped: gone.length, mayHaveLanded: sent.map((item) => item.id) };
}

/**
 * The refusals that can pass, as others bring something back, take something away or finish something. A name
 * can be unknown for a while after the ledger was restored, until it is there again.
 */
const CAN_PASS: ReadonlySet<OutboxReason> = new Set<OutboxReason>([
  'group_deleted',
  'seat_cap',
  'currency_cap',
  'balance_cap',
  'bulk_running',
  'file_not_ready',
  'target_missing',
  'seat_unknown',
  'daily_cap',
]);

/** Says whether a refusal can pass, so that sending the same change again makes sense. */
export const canPass = (reason: OutboxReason): boolean => CAN_PASS.has(reason);

/**
 * Lets a refused item wait again, for a person who wants to try once more: it goes out with the next round
 * under the same id and at the same place, and gets its answer anew. Only for a refusal that can pass; what
 * went wrong with the group or with who is here ends by itself or never. An item that needs another one
 * that was refused goes on waiting until that one is sent again too. Nothing happens to an item that the app
 * may not show. It says whether the item, if it may be shown, waits now.
 * Whoever calls this holds the lock of the outbox.
 */
export async function retry(store: LocalStore, id: string): Promise<boolean> {
  const seen = await readSeen(store);
  const item = seen.items.find((each) => each.id === id);
  if (item === undefined || !isShown(item, seen)) return false;
  if (item.reason === null) return true;
  if (!canPass(item.reason)) return false;
  const next: OutboxItem = { ...item, reason: null };
  delete next.issues;
  await store.commit({ outboxPut: [next] });
  return true;
}

/**
 * How many changes were given up since this was last asked, for the app to say so once. Whoever calls
 * this holds the lock of the outbox.
 */
export async function takeDiscarded(store: LocalStore): Promise<number> {
  const { discarded } = await store.meta();
  if (discarded > 0) await store.commit({ meta: { discarded: 0 } });
  return discarded;
}

/** What the app may show of the queue. */
export type ReviewList = {
  /** The items of the person who is here, those that wait and those that were refused, by `n`. */
  mine: OutboxItem[];
  /**
   * What nobody can say the owner of: made before the phone knew who was using it, or by a guest in a
   * group the phone is not in, where somebody signed in or the group is gone. How much, when the oldest
   * was made, and the ids to take it out by. It says nothing of what they hold. Some of it is somebody's
   * again once its group is back.
   */
  nobodys: { count: number; oldest: number | null; ids: string[] };
  /**
   * What waits for a sign-in, once a session has ended: how much, and when the oldest was made. Whose it
   * is shows only when somebody signs in, so until then nothing of it is told and no id is given to take
   * it out by. Nothing while somebody is here.
   */
  signedOut: { count: number; oldest: number | null };
};

/** How many some items are, and when the oldest of them was made. */
function sumOf(items: readonly OutboxItem[]): { count: number; oldest: number | null } {
  const times = items.map(({ queuedAt }) => queuedAt);
  return { count: items.length, oldest: times.length === 0 ? null : Math.min(...times) };
}

/**
 * The queue as the app may show it to whoever is here now. Each item is in it once, but for those that
 * are certainly somebody else's, which the next round gives up and counts.
 */
export async function reviewList(store: LocalStore): Promise<ReviewList> {
  const seen = await readSeen(store);
  const mine = seen.items.filter((item) => isShown(item, seen));
  const nobodys = seen.items.filter((item) => isNobodys(item, seen));
  const rest = seen.items.filter((item) => !mine.includes(item) && !nobodys.includes(item));
  return {
    mine,
    nobodys: { ...sumOf(nobodys), ids: nobodys.map(({ id }) => id) },
    signedOut: sumOf(seen.me === null ? rest : []),
  };
}

/** What the app says about the items it may show: how much waits and since when, and how much was refused. */
export function outboxStatus(
  items: OutboxItem[],
  now: number,
): { waiting: number; blocked: number; oldest: number | null; over24h: boolean } {
  const waiting = items.filter(({ reason }) => reason === null);
  const oldest = waiting.reduce<number | null>(
    (first, { queuedAt }) => (first === null ? queuedAt : Math.min(first, queuedAt)),
    null,
  );
  return {
    waiting: waiting.length,
    blocked: items.length - waiting.length,
    oldest,
    over24h: oldest !== null && now - oldest >= DAY_MS,
  };
}
