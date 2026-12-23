import {
  syncWeight,
  type ExpenseState,
  type MembershipRow,
  type PhoneOp,
  type SeatView,
} from '@pitchkin/engine';
import { billState, TEST_EPOCH } from '@pitchkin/testkit';
import type { LocalEntity, LocalGroup, OutboxItem } from '../../../../src/lib/sync/types';

/** The nth id of a kind of thing: a group, an op, a bill or an account. */
export function uuid(kind: 'group' | 'op' | 'thing' | 'account', n: number): string {
  const digit = { group: 'a', op: '9', thing: '8', account: 'b' }[kind];
  return `0199f2a0-0000-7000-${digit}000-${n.toString(16).padStart(12, '0')}`;
}

/** The nth seat id. */
export const seat = (n: number): string => `s${String(n).padStart(9, '0')}`;

/** The tags of two devices. */
export const TAG = 'tag-of-phone-one';
export const OTHER_TAG = 'tag-of-phone-two';

export const G = uuid('group', 1);
export const G2 = uuid('group', 2);

/** A bill split equally between seats; the first one paid. */
export function bill(e: string, seats: readonly string[], tot = 1_000, d?: string): ExpenseState {
  return billState(e, {
    tot,
    split: { m: 'equal', in: { seats: [...seats] } },
    pay: [{ s: seats[0] as string, a: tot }],
    ...(d === undefined ? {} : { d }),
  });
}

/** The op of a new bill; n numbers the op and the bill. */
export function addBill(
  n: number,
  seats: readonly string[] = [seat(1), seat(2)],
  o: { g?: string; tot?: number; d?: string } = {},
): PhoneOp {
  const e = uuid('thing', n);
  return {
    id: uuid('op', n),
    g: o.g ?? G,
    at: TEST_EPOCH,
    k: 'expense.put',
    e,
    b: 0,
    s: bill(e, seats, o.tot, o.d),
  };
}

/** The op of a new name. */
export function addSeat(n: number, seatId: string, o: { g?: string; name?: string } = {}): PhoneOp {
  const s = { name: o.name ?? 'Ana', st: 'active' };
  return { id: uuid('op', n), g: o.g ?? G, at: TEST_EPOCH, k: 'seat.add', e: seatId, s };
}

/** The op of a new comment. */
export function addComment(n: number, on: string, text = 'Thanks', g = G): PhoneOp {
  const e = uuid('thing', n);
  return { id: uuid('op', n), g, at: TEST_EPOCH, k: 'comment.add', e, s: { on, text } };
}

/** The op of a new group. */
export function createGroup(n: number, g = G, creator = seat(1)): PhoneOp {
  return {
    id: uuid('op', n),
    g,
    at: TEST_EPOCH,
    k: 'group.create',
    s: { name: 'Book club', t: 'trip', cur: 'USD', simp: 0 },
    create: {
      kind: 'group',
      seat: { id: creator, name: 'Bruno' },
      link: 'L'.repeat(22),
    },
  };
}

/** A queued item as enqueue makes it for an account's phone. */
export function queued(op: PhoneOp, n: number, over: Partial<OutboxItem> = {}): OutboxItem {
  return {
    id: op.id,
    n,
    g: op.g,
    op,
    weight: syncWeight('s' in op ? op.s : null),
    by: { tag: TAG, account: uuid('account', 1), seat: seat(1) },
    queuedAt: TEST_EPOCH,
    tries: 0,
    reason: null,
    ...over,
  };
}

/** A group as a sync lists it. */
export function member(g = G, over: Partial<MembershipRow> = {}): MembershipRow {
  return {
    g,
    seat: seat(1),
    via: 'account',
    kind: 'group',
    name: 'Book club',
    head_seq: 0,
    rev: 1,
    epoch: 1,
    balances: {},
    link_secret: 'L'.repeat(22),
    link_epoch: 1,
    deleted_at: null,
    purge_after: null,
    ...over,
  };
}

/** A stored group. */
export function local(g = G, over: Partial<LocalGroup> = {}): LocalGroup {
  return {
    id: g,
    member: member(g),
    cursor: 0,
    epoch: 1,
    group: null,
    groupAt: null,
    loading: null,
    sums: 'ok',
    redactions: [],
    ...over,
  };
}

/** A name as the phone keeps it. */
export function seatView(id: string, over: Partial<SeatView> = {}): SeatView {
  return {
    id,
    name: 'Ana',
    hh: null,
    acct: null,
    st: 'active',
    into: null,
    rev: 1,
    last_seq: 2,
    ...over,
  };
}

/** A stored comment, the simplest thing there is. */
export function entity(id: string, g = G, over: Partial<LocalEntity> = {}): LocalEntity {
  return {
    g,
    id,
    kind: 'comment',
    rev: 1,
    lastSeq: 3,
    state: { on: uuid('thing', 1), text: 'Thanks' },
    deleted: false,
    effect: null,
    ...over,
  };
}
