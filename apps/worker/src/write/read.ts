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
import { DAILY } from '../limits';
import type { Membership } from '../mw/member';
import type { Stmt } from '../ports/db';
import type { Ctx } from '../route';
import type { EntityHead, PlanInput } from './input';
import { keyOf } from './working';

/** How often a chain that was cut is read on, to find the op that added a name. */
const MORE_CHAINS = 4;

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
    const statements: Stmt[] = wanted.map((sql) => ({
      sql,
      params: [JSON.stringify(this.#lists.get(sql))],
    }));
    const results = await ctx.deps.db.batch(statements);
    return <T>(sql: string) => (results[wanted.indexOf(sql)]?.rows ?? []) as T[];
  }
}

const H = HOT_STATEMENTS;

/** Reads the chains asked for, oldest op first, the ops at some seqs, and the bills of comments. */
async function readChains(
  ctx: Ctx,
  wanted: Wanted,
  adding: readonly { g: string; e: string }[],
): Promise<{ chains: Map<string, OpRecord[]>; at: OpRecord[]; bills: WriteEntityRow[] }> {
  const rowsOf = await wanted.read(ctx, [H.sinceBase, H.opsAt, H.writeEntities]);
  const chains = new Map<string, OpRecord[]>();
  const take = (rows: OpRow[]): void => {
    for (const row of rows) {
      const key = keyOf(row.group_id, row.entity_id);
      chains.set(key, [...(chains.get(key) ?? []), toOpRecord(row)]);
    }
    for (const chain of chains.values()) chain.sort((a, b) => a.rev - b.rev);
  };
  take(rowsOf<OpRow>(H.sinceBase));

  // Only the first op of a name says which op added it, and a read leaves out the oldest first.
  for (let round = 0; round < MORE_CHAINS; round += 1) {
    const cut = adding.flatMap(({ g, e }) => {
      const prev = chains.get(keyOf(g, e))?.[0]?.prev_seq ?? null;
      return prev === null ? [] : [{ g, s: prev, b: 0 }];
    });
    if (cut.length === 0) break;
    take(await ctx.deps.db.all<OpRow>(H.sinceBase, JSON.stringify(cut)));
  }
  return {
    chains,
    at: rowsOf<OpRow>(H.opsAt).map(toOpRecord),
    bills: rowsOf<WriteEntityRow>(H.writeEntities),
  };
}

/** The first read: what the ops are about. Nothing is read of a group the caller is not in. */
function firstReads(ops: readonly PhoneOp[], members: ReadonlyMap<string, Membership>): Wanted {
  const wanted = new Wanted();
  for (const op of ops) {
    if (op.k === 'group.create') wanted.add(H.groupsByIds, op.g);
    const row = members.get(op.g)?.row;
    const reads = readsOf(op);
    if (row === undefined || reads === null) continue;
    if (needsSeats(op)) wanted.add(H.writeSeats, op.g);
    if (reads === 'group' && op.k !== 'group.create')
      wanted.add(H.writeGroups, { g: op.g, s: row.last_seq });
    if (reads === 'entity' && 'e' in op) wanted.add(H.writeEntities, { g: op.g, e: op.e });
    if (op.k === 'comment.add') {
      const { on } = (op.s ?? {}) as { on?: unknown };
      if (typeof on === 'string' && UUID.test(on)) wanted.add(H.writeEntities, { g: op.g, e: on });
    }
    if ('u' in op) wanted.add(H.opsAt, { g: op.g, s: op.u });
    if (op.k === 'link.reset') wanted.add(H.grantCounts, op.g);
  }
  return wanted;
}

/** Where a thing is now: its revision, the seq of its last op, and that op's id when it is known. */
type Place = { rev: number; seq: number; opId?: string; parentId?: string | null };

/** The second read: what happened since the revisions that are behind, and the ops of names. */
function laterReads(
  ops: readonly PhoneOp[],
  members: ReadonlyMap<string, Membership>,
  placeOf: (op: PhoneOp, reads: string) => Place | undefined,
  targets: ReadonlyMap<string, OpRecord>,
): { wanted: Wanted; adding: { g: string; e: string }[] } {
  const wanted = new Wanted();
  const adding: { g: string; e: string }[] = [];
  for (const op of ops) {
    const row = members.get(op.g)?.row;
    const reads = readsOf(op);
    if (row === undefined || reads === null || reads === 'link') continue;
    const place = placeOf(op, reads);
    if (place === undefined) continue;
    const { g } = op;
    if (op.k === 'seat.add') {
      wanted.add(H.sinceBase, { g, s: place.seq, b: 0 });
      adding.push({ g, e: op.e });
    }
    if (!('b' in op) || place.opId === op.id || (op.k === 'expense.put' && op.b === 0)) continue;
    const current = op.ep === row.epoch;
    if (current && op.b < place.rev) wanted.add(H.sinceBase, { g, s: place.seq, b: op.b });
    // A name's row does not hold its op, whose state the new one is made from.
    else if (reads === 'seat') wanted.add(H.opsAt, { g, s: place.seq });
    if (!('u' in op)) continue;
    const before = targets.get(keyOf(g, op.u))?.prev_seq ?? null;
    if (op.k === 'undo' && before !== null) wanted.add(H.opsAt, { g, s: before });
    // A comment that comes back needs its bill.
    if (place.parentId) wanted.add(H.writeEntities, { g, e: place.parentId });
  }
  return { wanted, adding };
}

/** What a device of a kind and a group may do, with the settings of this environment. */
export function capsOf({ env, limits }: Ctx['deps'], kind: Session['kind']): PlanInput['caps'] {
  return {
    deviceOps: (kind === 'account' ? DAILY.accountOps : DAILY.guestOps) * env.capScale,
    groupOps: DAILY.groupOps * env.capScale,
    seats: MAX_GROUP_SEATS,
    currencies: MAX_GROUP_CURRENCIES,
    guestSeatMargin: limits.guestSeatMargin,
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
  const rowsOf = await firstReads(ops, members).read(ctx, [
    H.writeSeats,
    H.writeEntities,
    H.writeGroups,
    H.opsAt,
    H.groupsByIds,
    H.grantCounts,
  ]);

  const seats = new Map<string, SeatRow[]>();
  for (const seat of rowsOf<SeatRow>(H.writeSeats))
    seats.set(seat.group_id, [...(seats.get(seat.group_id) ?? []), seat]);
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
  const { wanted, adding } = laterReads(ops, members, placeOf, targets);
  const { chains, at, bills } = await readChains(ctx, wanted, adding);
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
    },
    members,
    aliases: new Map(aliases),
    taken: new Map(
      rowsOf<{ id: string; created_by: string | null; first_op_id: string | null }>(
        H.groupsByIds,
      ).map((row) => [row.id, { createdBy: row.created_by, firstOpId: row.first_op_id ?? '' }]),
    ),
    seats,
    entities,
    groupOps,
    chains,
    grants: new Map(
      rowsOf<{ group_id: string; n: number }>(H.grantCounts).map((row) => [row.group_id, row.n]),
    ),
    targets,
    caps: capsOf(deps, session.kind),
    ops,
  };
}
