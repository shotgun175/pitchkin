import { HOT_STATEMENTS, type OpRow, type SeatRow, type WriteEntityRow } from '@pitchkin/db';
import {
  MAX_GROUP_CURRENCIES,
  MAX_GROUP_SEATS,
  upcast,
  UUID,
  type Effect,
  type OpRecord,
  type PhoneOp,
} from '@pitchkin/engine';
import { deviceAlias } from '../auth/alias';
import type { Session } from '../auth/session';
import { DAILY, hasReadAll } from '../limits';
import type { Membership } from '../mw/member';
import type { Stmt } from '../ports/db';
import type { Ctx } from '../route';
import { sinceKey, type EntityHead, type PlanInput, type ReadSoFar, type SinceItem } from './input';
import { InternalError } from './internal';
import { isWayOut, type WantedPart } from './plan';
import { isDeviceSpent, isGroupFull, limitOf } from './quota';
import { keyOf } from './working';

/** An op as phones get it, from its row. */
export function toOpRecord(row: OpRow): OpRecord {
  const parsed = (text: string | null): unknown => (text === null ? null : JSON.parse(text));
  return upcast({
    ...row,
    state: parsed(row.state),
    patch: parsed(row.patch),
    delta: parsed(row.delta),
  } as OpRecord);
}

/** A bill or a comment from its row, which holds all of its current op. */
function toHead(row: WriteEntityRow): EntityHead {
  const { group_id, id, kind, rev, last_seq, last_op_id, op_kind } = row;
  const head = toOpRecord({
    group_id,
    seq: last_seq,
    op_id: last_op_id,
    bundle_id: row.bundle_id,
    kind: op_kind,
    entity_kind: kind,
    entity_id: id,
    rev,
    prev_seq: row.prev_seq,
    undoes_seq: row.undoes_seq,
    actor_seat_id: row.actor_seat_id,
    actor_kind: row.actor_kind,
    device_id: row.device_id,
    state: row.state,
    patch: row.patch,
    delta: row.delta,
    client_at: row.client_at,
    created_at: row.created_at,
    schema_v: row.schema_v,
    redacted_at: row.redacted_at,
  });
  return {
    kind: head.entity_kind,
    rev,
    lastSeq: last_seq,
    lastOpId: last_op_id,
    createdSeq: row.created_seq,
    createdOpId: row.created_op_id,
    deleted: row.deleted === 1,
    effect: row.effect === null ? null : (JSON.parse(row.effect) as Effect),
    state: head.state,
    parentId: row.parent_id,
    fileIds: row.file_ids,
    head,
  };
}

/** Says whether an op adds, changes or names a name, or moves money. */
function needsSeats(op: PhoneOp): boolean {
  if ('ek' in op) return op.ek !== 'comment';
  if (op.k === 'group.set') return Object.hasOwn(op.p, 'defSplit');
  return ['seat.add', 'seat.set', 'expense.put', 'expense.delete'].includes(op.k);
}

/** The kind of thing an op is on, as far as it decides what to read. */
function readsOf(op: PhoneOp): 'group' | 'seat' | 'entity' | 'link' | null {
  if (op.k === 'unsupported' || op.k === 'malformed') return null;
  const kind = 'ek' in op ? op.ek : op.k.split('.')[0];
  if (kind === 'link') return 'link';
  return kind === 'group' || kind === 'seat' ? kind : 'entity';
}

/** What to read, each thing once. */
class Wanted {
  readonly #seen = new Set<string>();
  readonly #lists = new Map<string, unknown[]>();

  /** Adds an item to the list of a statement. */
  add(sql: string, item: unknown): void {
    const key = `${sql}\n${JSON.stringify(item)}`;
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.#lists.set(sql, [...(this.#lists.get(sql) ?? []), item]);
  }

  /** The items on the list of a statement. */
  listOf<T>(sql: string): T[] {
    return (this.#lists.get(sql) ?? []) as T[];
  }

  /** Reads everything in one batch, each statement only when something is on its list. */
  async read(ctx: Ctx, order: readonly string[]): Promise<<T>(sql: string) => T[]> {
    const wanted = order.filter((sql) => this.#lists.has(sql));
    const statements: Stmt[] = wanted.map((sql) => {
      const list = JSON.stringify(this.#lists.get(sql));
      const bounded = sql === HOT_STATEMENTS.sinceBase;
      return { sql, params: bounded ? [list, ctx.deps.limits.conflictBytes] : [list] };
    });
    const results = await ctx.deps.db.batch(statements);
    return <T>(sql: string) => (results[wanted.indexOf(sql)]?.rows ?? []) as T[];
  }
}

const H = HOT_STATEMENTS;

/**
 * The ops of a request that are refused whatever they are about, since their device or their group has
 * no room for them today, or their group is deleted and stays so. The session and the rows of the
 * groups say that before anything is read, and nothing that a request does makes room again. It only
 * spares reads for an op that waits behind another one: what an op needs it asks for anyway, so an op
 * that is wrongly taken for one of these is planned a round later, and never on less than it needs.
 */
function withoutRoom(
  ops: readonly PhoneOp[],
  members: ReadonlyMap<string, Membership>,
  session: Session,
  caps: PlanInput['caps'],
  now: number,
): ReadonlySet<PhoneOp> {
  const spent = isDeviceSpent(caps, session.opsToday, session.bytesToday);
  const restored = new Set(ops.filter(({ k }) => k === 'group.restore').map(({ g }) => g));
  return new Set(
    ops.filter((op) => {
      const member = members.get(op.g);
      if (spent || member === undefined) return spent;
      const { row, via } = member;
      if (row.deleted_at !== null && !isWayOut(op) && !restored.has(op.g)) return true;
      return isGroupFull(caps, now, row, via, limitOf(op));
    }),
  );
}

/**
 * The first read: what the ops are about, each a row or two. Nothing is read of a group the caller is
 * not in, and nothing that grows with a group: that waits until planning asks for it.
 */
function firstReads(ops: readonly PhoneOp[], members: ReadonlyMap<string, Membership>): Wanted {
  const wanted = new Wanted();
  for (const op of ops) {
    if (op.k === 'group.create') {
      wanted.add(H.groupsByIds, op.g);
      wanted.add(H.accountsByIds, op.g);
    }
    const row = members.get(op.g)?.row;
    const reads = readsOf(op);
    if (row === undefined || reads === null) continue;
    if (reads === 'seat' && 'e' in op) wanted.add(H.writeSeatsAt, { g: op.g, e: op.e });
    if (reads === 'group' && op.k !== 'group.create')
      wanted.add(H.writeGroups, { g: op.g, s: row.last_seq });
    if (reads === 'entity' && 'e' in op) wanted.add(H.writeEntities, { g: op.g, e: op.e });
    if (op.k === 'comment.add') {
      const { on } = (op.s ?? {}) as { on?: unknown };
      if (typeof on === 'string' && UUID.test(on)) wanted.add(H.writeEntities, { g: op.g, e: on });
    }
    if ('u' in op) wanted.add(H.opsAt, { g: op.g, s: op.u });
  }
  return wanted;
}

/** Where a thing is now: its revision, the seq of its last op, and that op's id when it is known. */
type Place = { rev: number; seq: number; opId?: string; parentId?: string | null };

/** What was read of the things that ops are about. */
type Things = Pick<PlanInput, 'seats' | 'entities' | 'groupOps'>;

/** Finds where the thing of an op is, as it was read. */
function placeOf({ seats, entities, groupOps }: Things, op: PhoneOp): Place | undefined {
  const reads = readsOf(op);
  if (reads === 'group') {
    const head = groupOps.get(op.g);
    return head && { rev: head.rev, seq: head.seq, opId: head.op_id };
  }
  if (reads === null || reads === 'link' || !('e' in op)) return undefined;
  if (reads === 'seat') {
    const seat = seats.get(op.g)?.find(({ id }) => id === op.e);
    return seat && { rev: seat.rev, seq: seat.last_seq };
  }
  const head = entities.get(keyOf(op.g, op.e));
  return head && { rev: head.rev, seq: head.lastSeq, opId: head.lastOpId, parentId: head.parentId };
}

/** The place of the thing an op changes, unless the op is the one that put it there or makes it. */
function placeBehind(things: Things, op: PhoneOp): Place | undefined {
  const place = placeOf(things, op);
  const isNew = op.k === 'expense.put' && op.b === 0;
  return !('b' in op) || place?.opId === op.id || isNew ? undefined : place;
}

/** The second read: the ops of names, and what an undo or a comment that comes back points to. */
function laterReads(
  ops: readonly PhoneOp[],
  members: ReadonlyMap<string, Membership>,
  things: Things,
  targets: ReadonlyMap<string, OpRecord>,
): Wanted {
  const wanted = new Wanted();
  for (const op of ops) {
    const place = members.has(op.g) ? placeBehind(things, op) : undefined;
    if (place === undefined) continue;
    const { g } = op;
    // A name's row does not hold its op, which tells a replay, and whose state the new one is made from.
    if (readsOf(op) === 'seat') wanted.add(H.opsAt, { g, s: place.seq });
    if (!('u' in op)) continue;
    const before = targets.get(keyOf(g, op.u))?.prev_seq ?? null;
    if (op.k === 'undo' && before !== null) wanted.add(H.opsAt, { g, s: before });
    // A comment that comes back needs its bill.
    if (place.parentId) wanted.add(H.writeEntities, { g, e: place.parentId });
  }
  return wanted;
}

/**
 * What happened to the thing of an op since the revision the op was made on, as a question to the
 * ledger, or null when nothing did or the revisions of the phone's copy mean nothing here.
 */
function sinceOf(input: PlanInput, op: PhoneOp): SinceItem | null {
  const row = input.members.get(op.g)?.row;
  const place = row === undefined ? undefined : placeBehind(input, op);
  if (row === undefined || place === undefined || !('b' in op)) return null;
  return op.ep === row.epoch && op.b < place.rev ? { g: op.g, s: place.seq, b: op.b } : null;
}

/**
 * The parts that grow with a group, for the ops that planning could not decide without them. The op
 * that asked gets what it asked for. Those after it in its group were not looked at, so they get what
 * an op of their kind may need, but never the number of guests: that is counted only for a reset which
 * asks for it.
 */
function moreReads(ctx: Ctx, input: PlanInput, wants: readonly WantedPart[]): Wanted {
  const wanted = new Wanted();
  const { names, counted, since } = input.read as ReadSoFar;
  const noRoom = withoutRoom(input.ops, input.members, ctx.session as Session, input.caps, ctx.now);
  const addNames = (g: string): void => {
    if (!names.has(g)) wanted.add(H.writeSeats, g);
  };
  const addSince = (item: SinceItem | null): void => {
    if (item !== null && since !== null && !since.has(sinceKey(item)))
      wanted.add(H.sinceBase, item);
  };
  for (const { op, want } of wants) {
    if (want === null) {
      if (noRoom.has(op)) continue;
      if (needsSeats(op)) addNames(op.g);
      addSince(sinceOf(input, op));
    } else if ('names' in want) addNames(want.names);
    else if ('guests' in want) {
      if (!counted.has(want.guests)) wanted.add(H.grantCounts, want.guests);
    } else addSince(want.since);
  }
  return wanted;
}

/**
 * Reads the parts that planning asked for and gives what was read with them. Planning then starts again.
 *
 * @throws {InternalError} When all of it was read before: then planning asks for what is not there.
 */
export async function readMore(
  ctx: Ctx,
  input: PlanInput,
  wants: readonly WantedPart[],
): Promise<PlanInput> {
  const read = input.read as ReadSoFar;
  const wanted = moreReads(ctx, input, wants);
  const groupsOf = (sql: string): string[] => wanted.listOf<string>(sql);
  const asked = wanted.listOf<SinceItem>(H.sinceBase);
  if (groupsOf(H.writeSeats).length + groupsOf(H.grantCounts).length + asked.length === 0)
    throw new InternalError('read_short');
  const rowsOf = await wanted.read(ctx, [H.writeSeats, H.grantCounts, H.sinceBase]);

  const seats = new Map(input.seats);
  for (const g of groupsOf(H.writeSeats)) seats.set(g, []);
  for (const seat of rowsOf<SeatRow>(H.writeSeats)) {
    // A name that was looked for stays as it was then, there or not: its op was read with it, and another
    // phone may have changed it since. The guard on the heads notices that when the plan is written.
    const old = input.seats.get(seat.group_id)?.find(({ id }) => id === seat.id);
    if (old !== undefined || !read.asked.has(keyOf(seat.group_id, seat.id)))
      seats.get(seat.group_id)?.push(old ?? seat);
  }
  const chains = new Map(input.chains);
  for (const row of rowsOf<OpRow>(H.sinceBase)) {
    const key = keyOf(row.group_id, row.entity_id);
    chains.set(key, [...(chains.get(key) ?? []), toOpRecord(row)]);
  }
  for (const [key, chain] of chains)
    chains.set(
      key,
      [...chain].sort((a, b) => a.rev - b.rev),
    );
  const grants = new Map(input.grants);
  for (const { group_id, n } of rowsOf<{ group_id: string; n: number }>(H.grantCounts))
    grants.set(group_id, n);
  return {
    ...input,
    seats,
    chains,
    grants,
    read: {
      ...read,
      names: new Set([...read.names, ...groupsOf(H.writeSeats)]),
      counted: new Set([...read.counted, ...groupsOf(H.grantCounts)]),
      since: read.since && new Set([...read.since, ...asked.map(sinceKey)]),
    },
  };
}

/** What a device of a kind and a group may do, with the settings of this environment. */
export function capsOf({ env, limits }: Ctx['deps'], kind: Session['kind']): PlanInput['caps'] {
  return {
    deviceOps: (kind === 'account' ? DAILY.accountOps : DAILY.guestOps) * env.capScale,
    groupOps: DAILY.groupOps * env.capScale,
    deviceBytes: DAILY.deviceBytes * env.capScale,
    groupBytes: DAILY.groupBytes * env.capScale,
    guestResets: DAILY.guestResets * env.capScale,
    accountResets: DAILY.accountResets * env.capScale,
    guestDeletes: DAILY.guestDeletes * env.capScale,
    accountDeletes: DAILY.accountDeletes * env.capScale,
    seats: MAX_GROUP_SEATS,
    currencies: MAX_GROUP_CURRENCIES,
    guestSeatMargin: limits.guestSeatMargin,
    conflictBytes: limits.conflictBytes,
  };
}

/**
 * Reads what planning some ops needs, as far as it is a row or two for each op. The memberships must
 * have been read before: their heads guard the write, so whatever changes after them is noticed.
 */
export async function readInput(
  ctx: Ctx,
  memberships: readonly Membership[],
  ops: readonly PhoneOp[],
): Promise<PlanInput> {
  const { deps, now } = ctx;
  const session = ctx.session as Session;
  const members = new Map(memberships.map((member) => [member.g, member]));
  const caps = capsOf(deps, session.kind);
  const first = firstReads(ops, members);
  const rowsOf = await first.read(ctx, [
    H.writeSeatsAt,
    H.writeEntities,
    H.writeGroups,
    H.opsAt,
    H.groupsByIds,
    H.accountsByIds,
  ]);

  const seats = new Map<string, SeatRow[]>();
  for (const seat of rowsOf<SeatRow>(H.writeSeatsAt))
    seats.set(seat.group_id, [...(seats.get(seat.group_id) ?? []), seat]);
  const entities = new Map<string, EntityHead>();
  const putHeads = (rows: readonly WriteEntityRow[]): void => {
    for (const row of rows) entities.set(keyOf(row.group_id, row.id), toHead(row));
  };
  putHeads(rowsOf<WriteEntityRow>(H.writeEntities));
  const targets = new Map<string, OpRecord>();
  const putTargets = (rows: readonly OpRow[]): void => {
    for (const each of rows.map(toOpRecord)) targets.set(keyOf(each.group_id, each.seq), each);
  };
  putTargets(rowsOf<OpRow>(H.opsAt));
  const groupOps = new Map(
    rowsOf<OpRow>(H.writeGroups).map((row) => [row.group_id, toOpRecord(row)]),
  );

  const later = laterReads(ops, members, { seats, entities, groupOps }, targets);
  const laterOf = await later.read(ctx, [H.opsAt, H.writeEntities]);
  putHeads(laterOf<WriteEntityRow>(H.writeEntities));
  putTargets(laterOf<OpRow>(H.opsAt));

  const groups = [...new Set(ops.map(({ g }) => g))];
  const aliases = await Promise.all(
    groups.map(async (g) => [g, await deviceAlias(g, session.deviceId)] as const),
  );
  return {
    now,
    actor: {
      deviceKind: session.kind,
      accountId: session.accountId,
      deviceId: session.deviceId,
      opsToday: session.opsToday,
      bytesToday: session.bytesToday,
    },
    members,
    aliases: new Map(aliases),
    taken: new Map([
      // The id of an account is taken as well, and by nobody's op.
      ...rowsOf<{ id: string }>(H.accountsByIds).map(
        ({ id }) => [id, { createdBy: null, firstOpId: '' }] as const,
      ),
      ...rowsOf<{ id: string; created_by: string | null; first_op_id: string | null }>(
        H.groupsByIds,
      ).map(
        (row) => [row.id, { createdBy: row.created_by, firstOpId: row.first_op_id ?? '' }] as const,
      ),
    ]),
    seats,
    entities,
    groupOps,
    chains: new Map(),
    grants: new Map(),
    targets,
    read: {
      names: new Set(),
      asked: new Set(
        first.listOf<{ g: string; e: string }>(H.writeSeatsAt).map(({ g, e }) => keyOf(g, e)),
      ),
      counted: new Set(),
      // A device that may read no more today sees what a thing is, and none of what happened to it.
      since: hasReadAll(ctx) ? null : new Set(),
    },
    caps,
    ops,
  };
}
