import {
  applyOp,
  applyRedaction,
  balancesOf,
  effectOf,
  foldFromHeads,
  parseOpRecord,
  redactionsOf,
  redactOp,
  SCHEMA_VERSION,
  type Effect,
  type FilePurgeState,
  type GroupFold,
  type GroupState,
  type Head,
  type MembershipRow,
  type OpRecord,
  type PhoneOp,
  type RedactState,
  type SeatState,
  type SeatView,
} from '@pitchkin/engine';
import type { Commit, LocalEntity, LocalGroup, LocalStore } from './types';

/** Says whether this version of the app can read every row of an answer. */
export const canRead = (rows: readonly unknown[]): boolean =>
  rows.every((row) => {
    const read = parseOpRecord(row);
    return read.ok && read.value.schema_v <= SCHEMA_VERSION;
  });

/** A membership of which only the group and the phone's name in it are known. */
export const bareMember = (g: string, seat: string): MembershipRow => ({
  g,
  seat,
  via: 'guest',
  kind: 'group',
  name: '',
  head_seq: 0,
  rev: 0,
  epoch: 0,
  balances: {},
  link_secret: null,
  link_epoch: 0,
  deleted_at: null,
  purge_after: null,
});

/** Adds the lists of one commit to another. */
export function addTo(commit: Commit, part: Omit<Commit, 'meta' | 'wipe'>): void {
  const lists = commit as Record<string, unknown[] | undefined>;
  for (const [key, rows] of Object.entries(part)) lists[key] = [...(lists[key] ?? []), ...rows];
}

/** A stored name as the fold holds it. */
function headOfSeat({ name, hh, acct, st, into, rev, last_seq }: SeatView): Head {
  const state: SeatState = {
    name,
    st,
    ...(hh === null ? {} : { hh }),
    ...(acct === null ? {} : { acct }),
    ...(into === null ? {} : { into }),
  };
  return { kind: 'seat', rev, lastSeq: last_seq, state, deleted: false, effect: null };
}

/** A stored bill, payment or comment as the fold holds it. */
const headOfEntity = ({ kind, rev, lastSeq, state, deleted, effect }: LocalEntity): Head => ({
  kind,
  rev,
  lastSeq,
  state,
  deleted,
  effect,
});

/** A name of the fold as the phone keeps it. */
export function seatRow(id: string, { state, rev, lastSeq }: Head): SeatView {
  const { name, hh, acct, st, into } = state as SeatState;
  const optional = { hh: hh ?? null, acct: acct ?? null, into: into ?? null };
  return { id, name, st, ...optional, rev, last_seq: lastSeq };
}

/** A bill, payment or comment of the fold as the phone keeps it. */
export const entityRow = (g: string, id: string, head: Head): LocalEntity => ({ g, id, ...head });

/** A group's stored copy as a fold, its sums added up from the rows. */
export async function foldOf(store: LocalStore, local: LocalGroup): Promise<GroupFold> {
  const [seats, entities] = await Promise.all([store.seats(local.id), store.entities(local.id)]);
  return foldFromRows(local, seats, entities);
}

/** Rows of a group that were read already, as a fold. */
export function foldFromRows(
  { id, cursor, group, groupAt, redactions }: LocalGroup,
  seats: readonly SeatView[],
  entities: readonly LocalEntity[],
): GroupFold {
  return foldFromHeads(id, {
    headSeq: cursor,
    group:
      group === null || groupAt === null
        ? null
        : {
            kind: 'group',
            rev: groupAt.rev,
            lastSeq: groupAt.seq,
            state: group,
            deleted: group.del === 1,
            effect: null,
          },
    seats: seats.map((seat) => [seat.id, headOfSeat(seat)] as const),
    entities: entities.map((entity) => [entity.id, headOfEntity(entity)] as const),
    redactions,
  });
}

/** An op without what a later redaction took out of it, whenever the copy was made. */
export const cleaned = (fold: GroupFold, op: OpRecord): OpRecord =>
  redactionsOf(fold, op).reduce(redactOp, op);

/** A name without what a later redaction took out of it. */
export function cleanedSeat(fold: GroupFold, seat: SeatView): SeatView {
  const head = headOfSeat(seat);
  const key = { entity_kind: 'seat', entity_id: seat.id, seq: seat.last_seq } as const;
  return seatRow(seat.id, {
    ...head,
    state: redactionsOf(fold, key).reduce(applyRedaction, head.state),
  });
}

/** The redact events of a fold, as the phone keeps them. */
export const redactionsIn = (fold: GroupFold): LocalGroup['redactions'] =>
  [...fold.redactions.values()].flat().sort((a, b) => a.seq - b.seq);

/** Folds ops, all of which `canRead` let through; false when one of them does not belong. */
export function foldAll(fold: GroupFold, rows: readonly OpRecord[]): boolean {
  try {
    for (const row of rows) applyOp(fold, row);
    return true;
  } catch {
    return false;
  }
}

/** The cached ops that redact events list, without the text that has to go. */
export async function cleanedCache(
  store: LocalStore,
  fold: GroupFold,
  events: readonly OpRecord[],
): Promise<OpRecord[]> {
  const listed = events.filter(({ kind }) => kind === 'redact').map(({ state }) => state);
  const ids = new Set((listed as RedactState[]).map(({ e }) => e));
  const found = await Promise.all([...ids].map((id) => store.opsOf(fold.groupId, id)));
  return found.flat().map((op) => cleaned(fold, op));
}

/** What a run of pulled ops makes of a group. */
export type Pulled = {
  group: LocalGroup;
  fold: GroupFold;
  part: Pick<Commit, 'seats' | 'entities' | 'ops' | 'dropFiles'>;
};

/**
 * Folds pulled ops into the stored copy of a group. Null when they do not go on from its cursor one by
 * one, or one of them does not belong: then nothing of them is stored, and the group loads again.
 */
export async function pull(
  store: LocalStore,
  local: LocalGroup,
  rows: readonly OpRecord[],
): Promise<Pulled | null> {
  const { id: g, cursor } = local;
  if (rows.some(({ seq }, index) => seq !== cursor + 1 + index)) return null;
  const fold = await foldOf(store, local);
  if (!foldAll(fold, rows)) return null;

  const cache = await cleanedCache(store, fold, rows);
  const changed = new Set([...rows, ...cache].map(({ entity_id }) => entity_id));
  for (const { kind, state } of rows) if (kind === 'redact') changed.add((state as RedactState).e);
  const entities = [...fold.entities].filter(([id]) => changed.has(id));
  const seats = [...fold.seats].map(([id, head]) => seatRow(id, head));
  const { group } = fold;
  return {
    fold,
    group: {
      ...local,
      cursor: cursor + rows.length,
      group: (group?.state ?? null) as GroupState | null,
      groupAt: group === null ? null : { rev: group.rev, seq: group.lastSeq },
      redactions: redactionsIn(fold),
    },
    part: {
      entities: entities.map(([id, head]) => entityRow(g, id, head)),
      seats: seats.some(({ id }) => changed.has(id)) ? [{ g, rows: seats }] : [],
      ops: [...cache, ...rows.map((row) => cleaned(fold, row))],
      dropFiles: rows
        .filter(({ kind }) => kind === 'file.purge')
        .map(({ state }) => (state as FilePurgeState).id),
    },
  };
}

/** Balances as one text, in a fixed order and without zeros. */
const balanceText = (balances: Effect): string =>
  JSON.stringify(
    Object.entries(balances)
      .flatMap(([cur, seats]) =>
        Object.entries(seats).flatMap(([seat, n]) => (n === 0 ? [] : [`${cur} ${seat} ${n}`])),
      )
      .sort(),
  );

/** Says whether a fold gives the balances the server has. One too large for a number does not. */
export function agrees(fold: GroupFold, balances: Effect): boolean {
  try {
    return balanceText(balancesOf(fold)) === balanceText(balances);
  } catch {
    return false;
  }
}

/** The money an op moves, null for one that cannot be read. */
function moneyOf(kind: 'expense' | 'comment', state: unknown): Effect | null {
  try {
    return effectOf(kind, state);
  } catch {
    return null;
  }
}

/** The bill or comment a queued op makes, as it was typed; null for an op that makes neither. */
export function typedEntity(op: PhoneOp, rev: number, lastSeq: number): LocalEntity | null {
  if (op.k !== 'expense.put' && op.k !== 'comment.add') return null;
  const kind = op.k === 'expense.put' ? 'expense' : 'comment';
  const effect = moneyOf(kind, op.s);
  return { g: op.g, id: op.e, kind, rev, lastSeq, state: op.s, deleted: false, effect };
}

/** The names a queued op makes, as they were typed: a new group brings the one of its creator. */
export function typedSeats(op: PhoneOp, rev: number, lastSeq: number): SeatView[] {
  const base = { hh: null, acct: null, st: 'active', into: null, rev, last_seq: lastSeq } as const;
  if (op.k === 'group.create') return [{ ...base, ...op.create.seat }];
  if (op.k !== 'seat.add') return [];
  const { name, hh } = op.s as SeatState;
  return [{ ...base, id: op.e, name, hh: hh ?? null }];
}
