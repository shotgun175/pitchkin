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
import type { EntityHead, PlanInput } from './input';
import { isWayOut } from './plan';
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

/** Reads the chains asked for, oldest op first, the ops at some seqs, and the bills of comments. */
async function readChains(
  ctx: Ctx,
  wanted: Wanted,
): Promise<{ chains: Map<string, OpRecord[]>; at: OpRecord[]; bills: WriteEntityRow[] }> {
  const rowsOf = await wanted.read(ctx, [H.sinceBase, H.opsAt, H.writeEntities]);
  const chains = new Map<string, OpRecord[]>();
  for (const row of rowsOf<OpRow>(H.sinceBase)) {
    const key = keyOf(row.group_id, row.entity_id);
    chains.set(key, [...(chains.get(key) ?? []), toOpRecord(row)]);
  }
  for (const chain of chains.values()) chain.sort((a, b) => a.rev - b.rev);
  return {
    chains,
    at: rowsOf<OpRow>(H.opsAt).map(toOpRecord),
    bills: rowsOf<WriteEntityRow>(H.writeEntities),
  };
}

/**
 * The ops of a request that are refused whatever they are about, since their device or their group has
 * no room for them today, or their group is deleted and stays so. The session and the rows of the
 * groups say that before anything is read, and nothing that a request does makes room again. So of what
 * such an op is about only so much is read as tells whether it is there, and whether it landed before:
 * a few rows, however large or old its group is.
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
 * The first read: what the ops are about. Nothing is read of a group the caller is not in.
 *
 * @param noRoom - The ops that are refused anyway, of which only what tells a replay is read.
 */
function firstReads(
  ops: readonly PhoneOp[],
  members: ReadonlyMap<string, Membership>,
  noRoom: ReadonlySet<PhoneOp>,
): Wanted {
  const wanted = new Wanted();
  for (const op of ops) {
    if (op.k === 'group.create') {
      wanted.add(H.groupsByIds, op.g);
      wanted.add(H.accountsByIds, op.g);
    }
    const row = members.get(op.g)?.row;
    const reads = readsOf(op);
    if (row === undefined || reads === null) continue;
    const refused = noRoom.has(op);
    if (needsSeats(op) && !refused) wanted.add(H.writeSeats, op.g);
    else if (reads === 'seat' && 'e' in op) wanted.add(H.writeSeatsAt, { g: op.g, e: op.e });
    if (reads === 'group' && op.k !== 'group.create')
      wanted.add(H.writeGroups, { g: op.g, s: row.last_seq });
    if (reads === 'entity' && 'e' in op) wanted.add(H.writeEntities, { g: op.g, e: op.e });
    // The rest is what an op needs to land, or to show what it ran into.
    if (refused) continue;
    if (op.k === 'comment.add') {
      const { on } = (op.s ?? {}) as { on?: unknown };
      if (typeof on === 'string' && UUID.test(on)) wanted.add(H.writeEntities, { g: op.g, e: on });
    }
    if ('u' in op) wanted.add(H.opsAt, { g: op.g, s: op.u });
    // One that names another link than there is changes nothing, so nobody has to be counted for it.
    if (op.k === 'link.reset' && op.link.from === row.link_secret) wanted.add(H.grantCounts, op.g);
  }
  return wanted;
}

/** Where a thing is now: its revision, the seq of its last op, and that op's id when it is known. */
type Place = { rev: number; seq: number; opId?: string; parentId?: string | null };

/**
 * The second read: what happened since the revisions that are behind, and the ops of names.
 *
 * @param noRoom - The ops that are refused anyway, which never get as far as a conflict.
 * @param isBrief - Leaves out what happened, for a device that may read no more today.
 */
function laterReads(
  ops: readonly PhoneOp[],
  members: ReadonlyMap<string, Membership>,
  placeOf: (op: PhoneOp, reads: string) => Place | undefined,
  targets: ReadonlyMap<string, OpRecord>,
  noRoom: ReadonlySet<PhoneOp>,
  isBrief: boolean,
): Wanted {
  const wanted = new Wanted();
  for (const op of ops) {
    const row = members.get(op.g)?.row;
    const reads = readsOf(op);
    if (row === undefined || reads === null || reads === 'link') continue;
    const place = placeOf(op, reads);
    if (place === undefined) continue;
    const { g } = op;
    if (!('b' in op) || place.opId === op.id || (op.k === 'expense.put' && op.b === 0)) continue;
    if (noRoom.has(op)) {
      // Whether it is the op that made a name what it is, only that op tells.
      if (reads === 'seat') wanted.add(H.opsAt, { g, s: place.seq });
      continue;
    }
    const current = op.ep === row.epoch;
    if (current && op.b < place.rev) {
      if (!isBrief) wanted.add(H.sinceBase, { g, s: place.seq, b: op.b });
    }
    // A name's row does not hold its op, whose state the new one is made from.
    else if (reads === 'seat') wanted.add(H.opsAt, { g, s: place.seq });
    if (!('u' in op)) continue;
    const before = targets.get(keyOf(g, op.u))?.prev_seq ?? null;
    if (op.k === 'undo' && before !== null) wanted.add(H.opsAt, { g, s: before });
    // A comment that comes back needs its bill.
    if (place.parentId) wanted.add(H.writeEntities, { g, e: place.parentId });
  }
  return wanted;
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
 * Reads what planning some ops needs. The memberships must have been read before: their heads guard
 * the write, so whatever changes after them is noticed.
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
  const noRoom = withoutRoom(ops, members, session, caps, now);
  const rowsOf = await firstReads(ops, members, noRoom).read(ctx, [
    H.writeSeats,
    H.writeSeatsAt,
    H.writeEntities,
    H.writeGroups,
    H.opsAt,
    H.groupsByIds,
    H.accountsByIds,
    H.grantCounts,
  ]);

  const seats = new Map<string, SeatRow[]>();
  for (const seat of rowsOf<SeatRow>(H.writeSeats))
    seats.set(seat.group_id, [...(seats.get(seat.group_id) ?? []), seat]);
  for (const seat of rowsOf<SeatRow>(H.writeSeatsAt)) {
    const known = seats.get(seat.group_id) ?? [];
    if (!known.some(({ id }) => id === seat.id)) seats.set(seat.group_id, [...known, seat]);
  }
  const entities = new Map<string, EntityHead>();
  const putHeads = (rows: readonly WriteEntityRow[]): void => {
    for (const row of rows) entities.set(keyOf(row.group_id, row.id), toHead(row));
  };
  putHeads(rowsOf<WriteEntityRow>(H.writeEntities));
  const targets = new Map<string, OpRecord>();
  const putTargets = (ops: readonly OpRecord[]): void => {
    for (const each of ops) targets.set(keyOf(each.group_id, each.seq), each);
  };
  putTargets(rowsOf<OpRow>(H.opsAt).map(toOpRecord));
  const groupOps = new Map(
    rowsOf<OpRow>(H.writeGroups).map((row) => [row.group_id, toOpRecord(row)]),
  );

  const placeOf = (op: PhoneOp, reads: string): Place | undefined => {
    if (reads === 'group') {
      const head = groupOps.get(op.g);
      return head && { rev: head.rev, seq: head.seq, opId: head.op_id };
    }
    if (!('e' in op)) return undefined;
    if (reads === 'seat') {
      const seat = seats.get(op.g)?.find(({ id }) => id === op.e);
      return seat && { rev: seat.rev, seq: seat.last_seq };
    }
    const head = entities.get(keyOf(op.g, op.e));
    return (
      head && {
        rev: head.rev,
        seq: head.lastSeq,
        opId: head.lastOpId,
        parentId: head.parentId,
      }
    );
  };
  const { chains, at, bills } = await readChains(
    ctx,
    laterReads(ops, members, placeOf, targets, noRoom, hasReadAll(ctx)),
  );
  putHeads(bills);
  putTargets(at);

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
    chains,
    grants: new Map(
      rowsOf<{ group_id: string; n: number }>(H.grantCounts).map((row) => [row.group_id, row.n]),
    ),
    targets,
    caps,
    ops,
  };
}
