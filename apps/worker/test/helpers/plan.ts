import type { MembershipRowDb, SeatRow } from '@pitchkin/db';
import type { Effect, OpRecord, OpResult, PhoneOp } from '@pitchkin/engine';
import { billState, TEST_EPOCH, type BillInput } from '@pitchkin/testkit';
import { expect } from 'vitest';
import { utcDay } from '../../src/day';
import type { Membership } from '../../src/mw/member';
import type { Actor } from '../../src/write/actor';
import type { EntityHead, PlanInput } from '../../src/write/input';
import { omit } from '../../src/write/omit';
import { planOps } from '../../src/write/plan';
import { emptyWriteSet, type NewOp, type WriteSet } from '../../src/write/types';

/** An id made from a number; the first digits keep the kinds of ids apart. */
export const uuid = (n: number, kind = 0): string =>
  `0199f2a0-0000-7000-8000-${kind.toString(16)}${n.toString(16).padStart(11, '0')}`;

/** A seat id made from a number. */
export const seatNo = (n: number): string => `s${n.toString().padStart(9, '0')}`;

export const G = uuid(1, 0xa);
export const H = uuid(2, 0xa);
export const ANA = uuid(1, 0xc);
export const BO = uuid(2, 0xc);
export const SECRET = 'abcdefghijklmnopqrstuv';
/** The limits of a day and of a group where nothing else is said. */
export const CAPS: PlanInput['caps'] = {
  deviceOps: 1_000,
  groupOps: 2_000,
  seats: 200,
  currencies: 20,
  guestSeatMargin: 50,
  deviceBytes: 4_194_304,
  groupBytes: 16_777_216,
  guestResets: 10,
  accountResets: 20,
  guestDeletes: 10,
  accountDeletes: 20,
  conflictBytes: 262_144,
};

/** Who sends a request: a device, its account, and the names it holds as a guest by group. */
export type Caller = { device: string; account?: string; grants?: Record<string, string> };
/** Ana on her own phone, who starts the groups of these tests. */
export const ana: Caller = { device: 'device-ana', account: ANA };
export const bo: Caller = { device: 'device-bo', account: BO };

let ids = 0;
/** A new op id. */
export const opId = (): string => uuid((ids += 1), 0xf);

/** An op of a phone in group G, with an id, a time and the first epoch. */
export function op(k: string, fields: object = {}): PhoneOp {
  return { id: opId(), g: G, at: TEST_EPOCH - 5, ep: 1, k, ...fields } as unknown as PhoneOp;
}

/** The state of a group's settings. */
export const TRIP = { name: 'Lakeside cabin', t: 'trip', cur: 'USD', simp: 0 };

/** The op that starts a group, with its creator as seat 0. */
export function creates(g = G, fields: object = {}): PhoneOp {
  return op('group.create', {
    g,
    s: { ...TRIP },
    create: { kind: 'group', seat: { id: seatNo(0), name: 'Ana' }, link: SECRET },
    ...fields,
  });
}

/** An op that adds a name. */
export const adds = (e: string, name = 'Bo', fields: object = {}): PhoneOp =>
  op('seat.add', { e, s: { name, st: 'active' }, ...fields });

/** A bill split equally over some seats and paid by the first of them unless told. */
export function bill(e: string, seats: string[], more: Partial<BillInput> = {}): object {
  const tot = more.tot ?? 1_000;
  return billState(e, {
    tot,
    split: { m: 'equal', in: { seats } },
    pay: [{ s: seats[0] as string, a: tot }],
    ...more,
  });
}

/** An op that puts a bill; b 0 makes it. */
export const puts = (e: string, b: number, s: object, fields: object = {}): PhoneOp =>
  op('expense.put', { e, b, s, ...fields });

/** An op that changes some fields of a name. */
export const renames = (e: string, b: number, p: object, fields: object = {}): PhoneOp =>
  op('seat.set', { e, b, p, ...fields });

/** An op that undoes the op at a seq, the current one of a thing at revision b. */
export const undoes = (ek: string, e: string, b: number, u: number): PhoneOp =>
  op('undo', { ek, e, b, u });

/** An op that brings back what a thing was at a seq. */
export const restores = (ek: string, e: string, b: number, u: number): PhoneOp =>
  op('version.restore', { ek, e, b, u });

/** An op that comments on a bill. */
export const comments = (e: string, on: string, fields: object = {}): PhoneOp =>
  op('comment.add', { e, s: { on, text: 'Thanks for dinner' }, ...fields });

/** A group in memory: its row and who made it. */
type GroupRow = Omit<MembershipRowDb, 'seat_id' | 'via'> & { created_by: string };

/** An op as phones get it, from the row a write adds. */
export function recordOf({ g, state, patch, delta, ...rest }: NewOp): OpRecord {
  return {
    ...rest,
    group_id: g,
    state: JSON.parse(state) as Record<string, unknown>,
    patch: patch === null ? null : (JSON.parse(patch) as Record<string, unknown>),
    delta: delta === null ? null : (JSON.parse(delta) as Effect),
    redacted_at: null,
  };
}

/** What a request can change of a plan's input. */
export type Sending = {
  now?: number;
  opsToday?: number;
  bytesToday?: number;
  caps?: Partial<PlanInput['caps']>;
  /** Changes the input after it was put together from the tables. */
  input?: (input: PlanInput) => PlanInput;
};

/**
 * The tables a plan reads, in memory. Each request is planned on all of them and written back, so that
 * a test of the planner is a conversation and needs no database.
 */
export class Tables {
  readonly groups = new Map<string, GroupRow>();
  readonly seats = new Map<string, SeatRow[]>();
  readonly ops = new Map<string, OpRecord[]>();
  readonly entities = new Map<string, EntityHead>();
  /** How many phones of guests each group has. */
  readonly grants = new Map<string, number>();
  now = TEST_EPOCH;

  /** The memberships of a caller; an account's name counts before a guest's. */
  membersOf({ account, grants = {} }: Caller): Map<string, Membership> {
    const members = new Map<string, Membership>();
    for (const [g, group] of this.groups) {
      const row = omit(group, 'created_by');
      const own = account && this.seats.get(g)?.find((seat) => seat.account_id === account);
      const seatId = own ? own.id : grants[g];
      if (seatId === undefined) continue;
      const via = own ? 'account' : 'guest';
      members.set(g, { g, seatId, via, row: { ...row, seat_id: seatId, via } });
    }
    return members;
  }

  /** Everything a plan may read, for a caller and some ops. */
  inputFor(caller: Caller, ops: readonly PhoneOp[], sending: Sending = {}): PlanInput {
    const members = this.membersOf(caller);
    const { opsToday = 0, bytesToday = 0, caps = {}, now = this.now } = sending;
    const chains = new Map<string, OpRecord[]>();
    for (const phoneOp of ops) {
      const e = 'e' in phoneOp ? phoneOp.e : phoneOp.g;
      const base = 'b' in phoneOp ? phoneOp.b : 0;
      const chain = this.logOf(phoneOp.g).filter(
        (each) => each.entity_id === e && each.entity_kind !== 'event' && each.rev > base,
      );
      if (chain.length > 0) chains.set(`${phoneOp.g}/${e}`, chain);
    }
    const actor: Actor = {
      deviceKind: caller.account === undefined ? 'guest' : 'account',
      accountId: caller.account ?? null,
      deviceId: caller.device,
      opsToday,
      bytesToday,
    };
    const all = [...this.ops.values()].flat();
    const input: PlanInput = {
      now,
      actor,
      members,
      aliases: new Map(ops.map(({ g }) => [g, `alias-${caller.device}`])),
      taken: new Map(
        [...this.groups].map(([g, row]) => [
          g,
          { createdBy: row.created_by, firstOpId: this.logOf(g)[0]?.op_id ?? '' },
        ]),
      ),
      seats: this.seats,
      entities: this.entities,
      groupOps: new Map([...this.groups].map(([g, row]) => [g, this.at(g, row.last_seq)])),
      chains,
      grants: this.grants,
      targets: new Map(all.map((each) => [`${each.group_id}/${each.seq}`, each])),
      caps: { ...CAPS, ...caps },
      ops,
    };
    return sending.input?.(input) ?? input;
  }

  /** Plans a request and keeps what it writes. */
  send(
    caller: Caller,
    ops: readonly PhoneOp[],
    sending: Sending = {},
  ): { results: OpResult[]; writes: WriteSet } {
    const plan = planOps(this.inputFor(caller, ops, sending));
    this.keep(plan.writes);
    return plan;
  }

  /** Sends one op and gives its result. */
  one(caller: Caller, phoneOp: PhoneOp, sending: Sending = {}): OpResult {
    return this.send(caller, [phoneOp], sending).results[0] as OpResult;
  }

  /** The ops of a group in order. */
  logOf(g: string): OpRecord[] {
    return this.ops.get(g) ?? [];
  }

  /** The op of a group at a seq. */
  at(g: string, seq: number): OpRecord {
    return this.logOf(g).find((each) => each.seq === seq) as OpRecord;
  }

  /** The balances of a group. */
  balances(g = G): Effect {
    return JSON.parse(this.groups.get(g)?.balances ?? '{}') as Effect;
  }

  /** A copy to compare with later. */
  dump(): unknown {
    return structuredClone([this.groups, this.seats, this.ops, this.entities]);
  }

  /** Writes what a plan decided, as the database would. */
  keep(writes: WriteSet): void {
    for (const { g, kind, name, link_secret, created_by } of writes.groups) {
      const none = { deleted_at: null, purge_after: null, quota_day: null, quota_base_seq: null };
      const spent = {
        quota_bytes: 0,
        quota_guest_resets: 0,
        quota_account_resets: 0,
        quota_guest_deletes: 0,
        quota_account_deletes: 0,
      };
      const counts = {
        head_seq: 0,
        rev: 1,
        last_seq: 0,
        balances: '{}',
        link_epoch: 1,
        join_epoch: 0,
        epoch: 1,
      };
      const row = { id: g, kind, name, link_secret, created_by, bulk_job: null };
      this.groups.set(g, { ...row, ...none, ...spent, ...counts });
    }
    for (const each of writes.ops) this.ops.set(each.g, [...this.logOf(each.g), recordOf(each)]);
    for (const row of [...writes.entityInserts, ...writes.entityUpdates]) {
      const head = this.at(row.group_id, row.last_seq);
      this.entities.set(`${row.group_id}/${row.id}`, {
        kind: row.kind as EntityHead['kind'],
        rev: row.rev,
        lastSeq: row.last_seq,
        lastOpId: row.last_op_id,
        createdSeq: row.created_seq,
        createdOpId: this.at(row.group_id, row.created_seq).op_id,
        deleted: row.deleted === 1,
        effect: row.effect === null ? null : (JSON.parse(row.effect) as Effect),
        state: head.state,
        parentId: row.parent_id,
        fileIds: row.file_ids,
        head,
      });
    }
    for (const row of writes.seatInserts)
      this.seats.set(row.group_id, [
        ...(this.seats.get(row.group_id) ?? []),
        { ...row, created_at: this.now },
      ]);
    for (const { group_id, id, name, household, rev, last_seq } of writes.seatUpdates)
      this.seats.set(
        group_id,
        (this.seats.get(group_id) ?? []).map((seat) =>
          seat.id === id ? { ...seat, name, household, rev, last_seq } : seat,
        ),
      );
    for (const after of writes.groupsAfter)
      this.changeGroup(omit(after, 'g', 'last_activity_at'), after.g);
  }

  /** Changes a seat as another part of the Worker would, a removal or a claim. */
  changeSeat(id: string, change: Partial<SeatRow>, g = G): void {
    const seats = this.seats.get(g) ?? [];
    this.seats.set(
      g,
      seats.map((seat) => (seat.id === id ? { ...seat, ...change } : seat)),
    );
  }

  /** Changes the row of a group. */
  changeGroup(change: Partial<GroupRow>, g = G): void {
    this.groups.set(g, { ...(this.groups.get(g) as GroupRow), ...change });
  }
}

/** Ana's group G with some more names, seats 1 to n. */
export function startedGroup(names = 2): Tables {
  const tables = new Tables();
  const all = [creates(), ...Array.from({ length: names }, (_, i) => adds(seatNo(i + 1), `P${i}`))];
  tables.send(ana, all);
  return tables;
}

/** A guest who holds a seat of group G. */
export const guest = (seat = seatNo(1), device = 'device-guest'): Caller => ({
  device,
  grants: { [G]: seat },
});

/** The day of the tests' clock. */
export const TODAY = utcDay(TEST_EPOCH);

/** Sends an op that must write nothing, and gives its result: a refusal, a conflict or a replay. */
export function refused(
  tables: Tables,
  phoneOp: PhoneOp,
  caller: Caller = ana,
  sending: Sending = {},
): OpResult {
  const before = tables.dump();
  const { results, writes } = tables.send(caller, [phoneOp], sending);
  expect(writes).toEqual(emptyWriteSet());
  expect(tables.dump()).toEqual(before);
  return results[0] as OpResult;
}
