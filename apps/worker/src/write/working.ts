import { HOT_STATEMENTS, type MembershipRowDb, type SeatRow } from '@pitchkin/db';
import {
  deltaOf,
  effectOf,
  isTombstone,
  SCHEMA_VERSION,
  utf8Length,
  type Effect,
  type EntityKind,
  type ExpenseState,
  type OpKind,
  type OpRecord,
  type SeatState,
} from '@pitchkin/engine';
import { DAY_MS, utcDay } from '../day';
import { balancesWith, capReason, countsAfter, countsOf, type GroupCounts } from './group-caps';
import { Missing, sinceKey, type EntityHead, type PlanInput } from './input';
import { InternalError } from './internal';
import { omit } from './omit';
import { isDeviceSpent } from './quota';
import { stateFit } from './state-fit';
import { emptyWriteSet, type EntityRowIn, type WriteSet } from './types';

/** A group as the ops of a request leave it so far. */
export type GroupWork = {
  readonly g: string;
  /** The name the caller acts as there, and what gives it to them. */
  readonly seatId: string;
  readonly via: 'account' | 'guest';
  readonly row: Omit<MembershipRowDb, 'seat_id' | 'via' | 'balances'>;
  readonly seats: Map<string, SeatRow>;
  balances: Effect;
  /** Counted when first needed, then kept up to date. */
  counts: GroupCounts | null;
  /** The head it was read at, and whether it was deleted then; null for a group this request makes. */
  readonly start: { head: number; deleted: boolean } | null;
};

/** One op to write, before it has a place in its group. */
export type Change = {
  opId: string;
  kind: OpKind;
  entityKind: EntityKind;
  entityId: string;
  /** The state to store, as validation returned it, and the one it takes the place of. */
  state: unknown;
  before: unknown;
  rev: number;
  prevSeq: number | null;
  undoesSeq?: number;
  patch?: Record<string, unknown>;
  /** The time on the phone's clock; null for an op that the Worker makes itself. */
  clientAt: number | null;
};

/** Why a change that is right in itself does not land. */
export type CapReason = 'balance_cap' | 'seat_cap' | 'currency_cap';

/** How long joins are watched after a link was reset, in milliseconds. */
const WATCH_MS = 7 * DAY_MS;

/** What a group's row counts of a day. */
type Quota = Pick<
  MembershipRowDb,
  | 'quota_day'
  | 'quota_base_seq'
  | 'quota_bytes'
  | 'quota_guest_resets'
  | 'quota_account_resets'
  | 'quota_guest_deletes'
  | 'quota_account_deletes'
>;

/** The key of a thing of a group. */
export const keyOf = (g: string, e: string | number): string => `${g}/${e}`;

/** The ids of a state's files as JSON text, or null when it has none. */
function filesOf(state: unknown): string | null {
  const { files = [] } = state as Partial<ExpenseState>;
  return files.length === 0 ? null : JSON.stringify(files);
}

/**
 * The names of a group of which only those were read that ops are about. Whoever asks for another one,
 * or goes through them all, hears that the rest is missing: a name that was not read is not a name that
 * does not exist.
 */
class FewNames extends Map<string, SeatRow> {
  #g = '';
  /** The names that were looked for, by '<group>/<name>'. */
  #asked: ReadonlySet<string> = new Set();

  /** Starts from the names of a group that were read, and from which ones were looked for. */
  static of(g: string, rows: readonly SeatRow[], asked: ReadonlySet<string>): FewNames {
    const names = new FewNames(rows.map((seat) => [seat.id, seat]));
    names.#g = g;
    names.#asked = asked;
    return names;
  }

  /** Says that the other names are needed. */
  #missing(): never {
    throw new Missing({ names: this.#g });
  }

  /** A name, or undefined when it was looked for and is not there. */
  override get(id: string): SeatRow | undefined {
    return this.has(id) ? super.get(id) : undefined;
  }

  /** Says whether a name is there, when it was looked for or an op of this request made it. */
  override has(id: string): boolean {
    if (super.has(id)) return true;
    return this.#asked.has(keyOf(this.#g, id)) ? false : this.#missing();
  }

  /** All of them are not here. */
  override keys(): never {
    return this.#missing();
  }

  /** All of them are not here. */
  override values(): never {
    return this.#missing();
  }

  /** All of them are not here. */
  override entries(): never {
    return this.#missing();
  }

  /** All of them are not here. */
  override forEach(): never {
    return this.#missing();
  }

  /** All of them are not here. */
  override [Symbol.iterator](): never {
    return this.#missing();
  }
}

/**
 * What a request has read and what its ops made of it so far. An op sees those before it, and what it
 * adds is written at the end, all in one commit. An op that does not land leaves everything as it was.
 */
export class Working {
  readonly input: PlanInput;
  /** What the commit will do; finish adds the rows. */
  readonly #writes = emptyWriteSet();
  readonly #groups = new Map<string, GroupWork>();
  /** The things ops of this request changed, by key, with the revision they had, 0 for a new one. */
  readonly #entities = new Map<string, { head: EntityHead; start: number }>();
  readonly #seats = new Map<string, number>();
  /** The last op of this request on each thing. */
  readonly #heads = new Map<string, OpRecord>();
  /** The ops of this request and those they took the place of, by group and seq. */
  readonly #ops = new Map<string, OpRecord>();
  #accepted = 0;
  /** The bytes that the ops of this request store. */
  #bytes = 0;
  /** The bytes left for the ops that conflicts show, and whether one has shown any yet. */
  #room: number;
  #hasShown = false;

  /** Starts from what was read. */
  constructor(input: PlanInput) {
    this.input = input;
    this.#room = input.caps.conflictBytes;
  }

  /** The columns of a group with the day its ops are counted in moved to today. */
  #quota<T extends Quota & Pick<MembershipRowDb, 'head_seq'>>(row: T): T {
    const quota_day = utcDay(this.input.now);
    if (row.quota_day === quota_day)
      return { ...row, quota_base_seq: row.quota_base_seq ?? row.head_seq };
    const none = {
      quota_bytes: 0,
      quota_guest_resets: 0,
      quota_account_resets: 0,
      quota_guest_deletes: 0,
      quota_account_deletes: 0,
    };
    return { ...row, quota_day, quota_base_seq: row.head_seq, ...none };
  }

  /**
   * A group of the caller, or one that this request made. What is stored of a group is taken apart only
   * once an op asks for it.
   */
  group(g: string): GroupWork | undefined {
    const known = this.#groups.get(g);
    const member = this.input.members.get(g);
    if (known !== undefined || member === undefined) return known;
    const { row, seatId, via } = member;
    const group: GroupWork = {
      g,
      seatId,
      via,
      row: this.#quota(omit(row, 'seat_id', 'via', 'balances')),
      seats: this.#names(g),
      balances: JSON.parse(row.balances) as Effect,
      counts: null,
      start: { head: row.head_seq, deleted: row.deleted_at !== null },
    };
    this.#groups.set(g, group);
    return group;
  }

  /** The names of a group as they were read: all of them, or those that ops are about. */
  #names(g: string): Map<string, SeatRow> {
    const { seats, read } = this.input;
    const rows = seats.get(g) ?? [];
    if (read !== undefined && !read.names.has(g)) return FewNames.of(g, rows, read.asked);
    return new Map(rows.map((seat) => [seat.id, seat]));
  }

  /** Where a thing was when the request began: its revision and the seq of its last op. */
  #stored(g: string, kind: EntityKind, e: string): { rev: number; seq: number } | undefined {
    const { groupOps, seats, entities } = this.input;
    if (kind === 'group') return e === g ? groupOps.get(g) : undefined;
    if (kind === 'seat') {
      const seat = seats.get(g)?.find(({ id }) => id === e);
      return seat && { rev: seat.rev, seq: seat.last_seq };
    }
    const head = entities.get(keyOf(g, e));
    return head && { rev: head.rev, seq: head.lastSeq };
  }

  /**
   * The ops of a thing since a revision, oldest first, as far as they were read.
   *
   * @throws {Missing} When there are some and they were not asked for yet.
   */
  chainOf({ g }: GroupWork, kind: EntityKind, e: string, base: number): readonly OpRecord[] {
    const { chains, read } = this.input;
    const stored = read?.since ? this.#stored(g, kind, e) : undefined;
    if (read?.since && stored !== undefined && base < stored.rev) {
      const since = { g, s: stored.seq, b: base };
      if (!read.since.has(sinceKey(since))) throw new Missing({ since });
    }
    return chains.get(keyOf(g, e)) ?? [];
  }

  /**
   * How many places of guests a reset of a group's link ends.
   *
   * @throws {Missing} When they were not counted yet.
   */
  guestsOf(g: string): number {
    const { grants, read } = this.input;
    if (read !== undefined && !read.counted.has(g)) throw new Missing({ guests: g });
    return grants.get(g) ?? 0;
  }

  /** Adds a group. It exists from here on, so nothing may refuse its first ops any more. */
  addGroup(made: WriteSet['groups'][number], seatId: string): GroupWork {
    this.#writes.groups.push(made);
    const group: GroupWork = {
      g: made.g,
      seatId,
      via: 'account',
      row: this.#quota({
        id: made.g,
        kind: made.kind,
        name: made.name,
        head_seq: 0,
        rev: 0,
        last_seq: 0,
        link_secret: made.link_secret,
        link_epoch: 1,
        join_epoch: 0,
        epoch: 1,
        deleted_at: null,
        purge_after: null,
        quota_day: null,
        quota_base_seq: null,
        quota_bytes: 0,
        quota_guest_resets: 0,
        quota_account_resets: 0,
        quota_guest_deletes: 0,
        quota_account_deletes: 0,
        bulk_job: null,
      }),
      seats: new Map(),
      balances: {},
      counts: null,
      start: null,
    };
    this.#groups.set(made.g, group);
    return group;
  }

  /** A bill or a comment as it is now. */
  entity(g: string, e: string): EntityHead | undefined {
    const key = keyOf(g, e);
    return this.#entities.get(key)?.head ?? this.input.entities.get(key);
  }

  /** The op that made a thing what it is now, as far as it was read. */
  headOf({ g, seats }: GroupWork, kind: EntityKind, e: string): OpRecord | undefined {
    const key = keyOf(g, e);
    const own = this.#heads.get(key);
    if (own !== undefined) return own;
    if (kind === 'group') return e === g ? this.input.groupOps.get(g) : undefined;
    if (kind !== 'seat') return this.entity(g, e)?.head;
    const seq = seats.get(e)?.last_seq;
    const last = this.input.chains.get(key)?.at(-1);
    return last?.seq === seq ? last : this.input.targets.get(keyOf(g, seq ?? 0));
  }

  /** The op of a group at a seq, as far as it was read or made here. */
  opAt(g: string, seq: number): OpRecord | undefined {
    return this.#ops.get(keyOf(g, seq)) ?? this.input.targets.get(keyOf(g, seq));
  }

  /** Takes the room of an op that a conflict shows, or says that there is none left. */
  showOp(op: OpRecord): boolean {
    const size = utf8Length(JSON.stringify(op));
    if (size > this.#room) return false;
    this.#room -= size;
    return true;
  }

  /** The same for the current op of a thing, which the first conflict shows whatever it weighs. */
  showHead(head: OpRecord | undefined): boolean {
    if (head === undefined || this.showOp(head)) {
      this.#hasShown ||= head !== undefined;
      return true;
    }
    if (this.#hasShown) return false;
    this.#hasShown = true;
    this.#room = 0;
    return true;
  }

  /** Counts an op of the phone that landed. */
  accept(): void {
    this.#accepted += 1;
  }

  /** Says whether the device has made all the changes, or stored all the bytes, that it may today. */
  get isSpent(): boolean {
    const { caps, actor } = this.input;
    return isDeviceSpent(caps, actor.opsToday + this.#accepted, actor.bytesToday + this.#bytes);
  }

  /** Queues a job, or takes one back. */
  job(job: WriteSet['jobsUp'][number]): void {
    this.#writes.jobsUp.push(job);
  }

  /** Takes a job back. */
  cancelJob(id: string): void {
    this.#writes.jobsDel.push(id);
  }

  /** Ends the places of the guests of a group whose link was reset, and watches who joins after it. */
  endGrants(g: string): void {
    this.#writes.endGrants.push(g);
  }

  /**
   * Adds an op with everything that follows from it: its delta, the balances, the counts and the row of
   * what it changes. When a cap forbids it, it says which, and nothing has changed.
   *
   * @throws {InternalError} When the state does not fit the op; a phone's own state was checked before.
   */
  land(group: GroupWork, change: Change): CapReason | null {
    const { g } = group;
    const { entityKind, entityId, state } = change;
    const fields = { kind: change.kind, entity_kind: entityKind, entity_id: entityId };
    if (stateFit({ ...fields, state: state as Record<string, unknown> }, change.before).length > 0)
      throw new InternalError('state_misfit');

    const old = this.entity(g, entityId);
    const deleted = isTombstone(state);
    const moves = entityKind === 'expense';
    const effect = moves && !deleted ? effectOf(entityKind, state) : null;
    const delta = moves ? deltaOf(old && !old.deleted ? old.effect : null, effect) : {};
    const balances = balancesWith(group.balances, delta);
    if (balances === null) return 'balance_cap';
    const counts = this.#counts(group, change, delta, balances);
    if (typeof counts === 'string') return counts;
    group.counts = counts;
    group.balances = balances;

    const op = this.#record(group, change, moves ? delta : null);
    if (entityKind === 'seat') this.#putSeat(group, op);
    else if (entityKind === 'group') this.#putGroup(group, op);
    else if (entityKind !== 'event') {
      const start = this.#entities.get(keyOf(g, entityId))?.start ?? old?.rev ?? 0;
      const live = deleted ? null : state;
      const head: EntityHead = {
        kind: entityKind,
        rev: op.rev,
        lastSeq: op.seq,
        lastOpId: op.op_id,
        createdSeq: old?.createdSeq ?? op.seq,
        createdOpId: old?.createdOpId ?? op.op_id,
        deleted,
        effect: deleted ? (old?.effect ?? null) : effect,
        state,
        parentId:
          entityKind === 'comment' && live !== null
            ? (live as { on: string }).on
            : (old?.parentId ?? null),
        fileIds: live === null ? (old?.fileIds ?? null) : filesOf(live),
        head: op,
      };
      this.#entities.set(keyOf(g, entityId), { head, start });
    }
    return null;
  }

  /** The counts of a group after a change, or the cap that forbids it. */
  #counts(
    group: GroupWork,
    change: Change,
    delta: Effect,
    balances: Effect,
  ): GroupCounts | CapReason | null {
    const { caps } = this.input;
    const own = change.entityKind === 'seat' ? change.entityId : null;
    const touched = Object.values(delta).flatMap((row) => Object.keys(row));
    if (own !== null) touched.push(own);
    // What touches no name and no money leaves the counts as they are, and needs none of the names.
    if (touched.length === 0) return group.counts;
    const before = group.counts ?? countsOf([...group.seats.values()], group.balances);
    const active = (seat: string): boolean => group.seats.get(seat)?.status === 'active';
    const after = countsAfter(
      before,
      { active, balances: group.balances },
      {
        active: (seat) =>
          seat === own ? (change.state as SeatState).st === 'active' : active(seat),
        balances,
      },
      touched,
    );
    const margin = change.kind === 'seat.add' && group.via === 'guest' ? caps.guestSeatMargin : 0;
    return capReason(before, after, { ...caps, seats: caps.seats - margin }) ?? after;
  }

  /** Gives an op the next place in its group and adds it to the writes. */
  #record(group: GroupWork, change: Change, delta: Effect | null): OpRecord {
    const { g, row, seatId, via } = group;
    row.head_seq += 1;
    const op: OpRecord = {
      group_id: g,
      seq: row.head_seq,
      op_id: change.opId,
      bundle_id: null,
      kind: change.kind,
      entity_kind: change.entityKind,
      entity_id: change.entityId,
      rev: change.rev,
      prev_seq: change.prevSeq,
      undoes_seq: change.undoesSeq ?? null,
      actor_seat_id: seatId,
      actor_kind: via,
      device_id: this.input.aliases.get(g) ?? null,
      state: change.state as Record<string, unknown>,
      patch: change.patch ?? null,
      delta,
      client_at: change.clientAt,
      created_at: this.input.now,
      schema_v: SCHEMA_VERSION,
      redacted_at: null,
    };
    const state = JSON.stringify(op.state);
    const patch = op.patch === null ? null : JSON.stringify(op.patch);
    const stored = { state, patch, delta: delta === null ? null : JSON.stringify(delta) };
    const bytes = utf8Length(`${state}${patch ?? ''}${stored.delta ?? ''}`);
    row.quota_bytes += bytes;
    this.#bytes += bytes;
    this.#writes.ops.push({
      ...omit(op, 'group_id', 'redacted_at'),
      g,
      actor_kind: via,
      ...stored,
    });
    if (change.entityKind !== 'event') {
      const old = this.headOf(group, change.entityKind, change.entityId);
      for (const each of old === undefined ? [op] : [old, op])
        this.#ops.set(keyOf(g, each.seq), each);
      this.#heads.set(keyOf(g, change.entityId), op);
    }
    return op;
  }

  /** Puts a name as an op left it; whoever claims it does so now. */
  #putSeat({ g, seats }: GroupWork, op: OpRecord): void {
    const { kind, entity_id: id, state, rev, seq } = op;
    const old = seats.get(id);
    const key = keyOf(g, id);
    if (!this.#seats.has(key)) this.#seats.set(key, old?.rev ?? 0);
    const { now } = this.input;
    const { name, hh = null, acct = null, st, into = null } = state as SeatState;
    seats.set(id, {
      group_id: g,
      id,
      name,
      account_id: acct,
      household: hh,
      status: st,
      merged_into: into,
      rev,
      last_seq: seq,
      created_seq: old?.created_seq ?? seq,
      created_op_id: old?.created_op_id ?? op.op_id,
      claimed_at: kind === 'seat.claim' ? now : (old?.claimed_at ?? null),
      created_at: old?.created_at ?? now,
    });
  }

  /** Puts the settings of a group as an op left them. */
  #putGroup({ row }: GroupWork, { state, rev, seq }: OpRecord): void {
    row.name = state['name'] as string;
    row.rev = rev;
    row.last_seq = seq;
  }

  /** Everything the commit has to do. */
  finish(): WriteSet {
    const writes = this.#writes;
    const { now, actor } = this.input;
    for (const { g, row, start, balances } of this.#groups.values()) {
      if (row.head_seq === (start?.head ?? 0)) continue;
      if (start !== null) writes.heads.push({ g, h: start.head, del: start.deleted ? 1 : 0 });
      writes.groupsAfter.push({
        g,
        head_seq: row.head_seq,
        name: row.name,
        rev: row.rev,
        last_seq: row.last_seq,
        balances: JSON.stringify(balances),
        link_secret: row.link_secret,
        link_epoch: row.link_epoch,
        join_epoch: row.join_epoch,
        deleted_at: row.deleted_at,
        purge_after: row.purge_after,
        last_activity_at: now,
        quota_day: utcDay(now),
        quota_base_seq: row.quota_base_seq ?? 0,
        quota_bytes: row.quota_bytes,
        quota_guest_resets: row.quota_guest_resets,
        quota_account_resets: row.quota_account_resets,
        quota_guest_deletes: row.quota_guest_deletes,
        quota_account_deletes: row.quota_account_deletes,
      });
    }
    for (const { head, start } of this.#entities.values()) {
      const { group_id, entity_id: id } = head.head;
      const row = rowOf(group_id, id, head);
      if (start === 0) writes.entityInserts.push(row);
      else {
        writes.entityUpdates.push(row);
        writes.revs.push({ g: group_id, e: id, r: start });
      }
    }
    for (const [key, start] of this.#seats) {
      const [g = '', e = ''] = key.split('/');
      const seat = this.#groups.get(g)?.seats.get(e);
      if (seat === undefined) continue;
      const row = omit(seat, 'created_at');
      if (start === 0) writes.seatInserts.push(row);
      else {
        writes.seatUpdates.push(row);
        writes.seatRevs.push({ g, e, r: start });
      }
    }
    if (writes.endGrants.length > 0) {
      const watches = JSON.stringify(writes.endGrants.map((g) => `reset_watch:${g}`));
      writes.last.push({
        sql: HOT_STATEMENTS.startCounters,
        params: [watches, now + WATCH_MS],
      });
    }
    if (this.#accepted > 0)
      writes.deviceOps = {
        id: actor.deviceId,
        day: utcDay(now),
        n: this.#accepted,
        bytes: this.#bytes,
      };
    return writes;
  }
}

/** The row of a bill or a comment. */
function rowOf(g: string, id: string, head: EntityHead): EntityRowIn {
  return {
    group_id: g,
    id,
    kind: head.kind,
    rev: head.rev,
    last_seq: head.lastSeq,
    last_op_id: head.lastOpId,
    created_seq: head.createdSeq,
    deleted: head.deleted ? 1 : 0,
    effect: head.effect === null ? null : JSON.stringify(head.effect),
    file_ids: head.fileIds,
    parent_id: head.parentId,
  };
}
