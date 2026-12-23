import {
  addEffect,
  balancesOf,
  isObject,
  type Effect,
  type GroupState,
  type MembershipRow,
  type SeatView,
} from '@pitchkin/engine';
import { foldFromRows, typedEntity, typedSeats } from './apply';
import { ownerOf } from './outbox';
import type {
  Identity,
  LocalEntity,
  LocalGroup,
  LocalStore,
  OutboxItem,
  OutboxReason,
} from './types';

/** What a view says of a row that is only in the queue: that it waits, or why it was refused. */
export type Mark = {
  pending?: true;
  reason?: Exclude<OutboxReason, null>;
  /** The id of its item; no such key when the server holds the row. */
  item?: string;
};

/** One group as a screen shows it: the phone's copy with its queue laid over it. */
export type GroupView = Mark & {
  id: string;
  member: MembershipRow;
  /** The settings, null until the first page is in. */
  group: GroupState | null;
  /** Says that the group is being loaded from the start. */
  loading: boolean;
  /** The epoch a change made on this view carries; null where the rows are of two epochs, or of none. */
  epoch: number | null;
  /** The revision a change of the settings is made on. `member.rev` moves before the rows do. */
  rev: number | null;
  /** Every name, removed and merged ones too. */
  seats: (SeatView & Mark)[];
  /** Everything else, deleted things too. */
  entities: (LocalEntity & Mark)[];
  /** What everybody is owed, with what waits and without what was refused. */
  balances: MembershipRow['balances'];
};

/** What every view needs of the queue, read before the groups. */
type Queue = { items: OutboxItem[]; me: Identity | null };

/**
 * Reads the queue. It comes before the rows, so a change that lands meanwhile is seen in both places,
 * where the server's row counts, and never in neither.
 */
async function readQueue(store: LocalStore): Promise<Queue> {
  const items = await store.outbox();
  return { items, me: (await store.meta()).identity };
}

/** The items of a group that the person who is here may see: nobody else's, nor what nobody owns. */
function shownItems({ items, me }: Queue, g: string, local: LocalGroup | null): OutboxItem[] {
  const seats = new Map(local === null ? [] : [[g, local.member.seat]]);
  return items.filter((item) => {
    if (item.g !== g || item.reason === 'identity') return false;
    if (me === null) return item.by.tag === null;
    const owner = ownerOf(item, me, seats);
    // Nobody can say whose it is, but on another device it was somebody else's.
    return owner === 'mine' || (owner === 'unknown' && item.by.tag === me.tag);
  });
}

/** The mark of an item on its rows. */
const markOf = ({ id, reason }: OutboxItem): Mark =>
  reason === null ? { pending: true, item: id } : { reason, item: id };

/** The membership of a group that is only in the queue, made from the op that starts it. */
function queuedMember({ g, op }: OutboxItem): MembershipRow | null {
  if (op.k !== 'group.create') return null;
  const { kind, seat, link } = op.create;
  const name = isObject(op.s) ? op.s['name'] : null;
  return {
    g,
    seat: seat.id,
    via: 'account',
    kind,
    name: typeof name === 'string' ? name : '',
    head_seq: 0,
    rev: 0,
    epoch: 0,
    balances: {},
    link_secret: link,
    link_epoch: 0,
    deleted_at: null,
    purge_after: null,
  };
}

/** The balances of the rows, or the server's while the rows are not whole, or do not add up to them. */
function heldBalances(
  local: LocalGroup,
  seats: readonly SeatView[],
  entities: readonly LocalEntity[],
): Effect {
  if (local.loading !== null || local.group === null || local.sums === 'off')
    return local.member.balances;
  try {
    return balancesOf(foldFromRows(local, seats, entities));
  } catch {
    return local.member.balances;
  }
}

/** Balances with what waits added; what cannot be added up is left out. */
function withWaiting(held: Effect, waiting: readonly LocalEntity[]): Effect {
  let balances = held;
  for (const { effect } of waiting) {
    if (effect === null) continue;
    const next = structuredCopy(balances);
    try {
      addEffect(next, effect, 1);
      balances = next;
    } catch {
      continue;
    }
  }
  return balances;
}

/** A copy of balances that shares nothing with them. */
const structuredCopy = (balances: Effect): Effect =>
  Object.fromEntries(Object.entries(balances).map(([cur, seats]) => [cur, { ...seats }]));

/** Lays the queue over what the store has of a group. */
async function build(store: LocalStore, queue: Queue, g: string): Promise<GroupView | null> {
  const local = await store.group(g);
  const items = shownItems(queue, g, local);
  const making = items.find(({ op }) => op.k === 'group.create');
  const member = local?.member ?? (making === undefined ? null : queuedMember(making));
  if (member === null) return null;

  const [seats, entities]: [(SeatView & Mark)[], (LocalEntity & Mark)[]] = await Promise.all([
    store.seats(g),
    store.entities(g),
  ]);
  const balances = local === null ? {} : heldBalances(local, seats, entities);
  const held = new Set([...seats, ...entities].map(({ id }) => id));
  const waiting: LocalEntity[] = [];
  for (const item of items) {
    const mark = markOf(item);
    for (const seat of typedSeats(item.op, 0, 0))
      if (!held.has(seat.id)) seats.push({ ...seat, ...mark });
    const entity = typedEntity(item.op, 0, 0);
    if (entity === null || held.has(entity.id)) continue;
    entities.push({ ...entity, ...mark });
    if (item.reason === null) waiting.push(entity);
  }
  const typed = making?.op.k === 'group.create' ? (making.op.s as GroupState) : null;
  const isMixed = local !== null && local.loading !== null && local.loading !== '';
  return {
    ...(local === null && making !== undefined ? markOf(making) : {}),
    id: g,
    member,
    group: local === null ? typed : local.group,
    loading: local !== null && local.loading !== null,
    epoch: local === null || isMixed ? null : local.epoch,
    rev: local?.groupAt?.rev ?? null,
    seats,
    entities,
    balances: withWaiting(balances, waiting),
  };
}

/** One group; null when neither the store nor the queue has it. */
export async function viewGroup(store: LocalStore, g: string): Promise<GroupView | null> {
  return build(store, await readQueue(store), g);
}

/** Every group, those that are only in the queue too. */
export async function viewGroups(store: LocalStore): Promise<GroupView[]> {
  const queue = await readQueue(store);
  const ids = new Set([
    ...(await store.groups()).map(({ id }) => id),
    ...queue.items.filter(({ op }) => op.k === 'group.create').map(({ g }) => g),
  ]);
  const views = await Promise.all([...ids].map((id) => build(store, queue, id)));
  return views.filter((view) => view !== null);
}
