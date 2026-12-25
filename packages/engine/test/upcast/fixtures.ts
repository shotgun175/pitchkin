// The frozen fixtures of spec 12.3: ops of every kind at every schema_v ever shipped, and money
// states per engine version. They are never edited; CI compares them with the last release tag
// (scripts/append-only.mjs). A new schema_v or engine version adds a folder and its entries here.
import eng1DinarThreeWay from './eng/1/dinar-three-way.json';
import eng1EqualThreeWay from './eng/1/equal-three-way.json';
import eng1SharesTwoOneOne from './eng/1/shares-two-one-one.json';
import eng1YenTwoWay from './eng/1/yen-two-way.json';
import v1CommentAdd from './v1/comment.add.json';
import v1CommentDelete from './v1/comment.delete.json';
import v1DeviceJoin from './v1/device.join.json';
import v1DeviceSignout from './v1/device.signout.json';
import v1ExpenseDelete from './v1/expense.delete.json';
import v1ExpensePut from './v1/expense.put.json';
import v1FilePurge from './v1/file.purge.json';
import v1GroupCreate from './v1/group.create.json';
import v1GroupDelete from './v1/group.delete.json';
import v1GroupRestore from './v1/group.restore.json';
import v1GroupSet from './v1/group.set.json';
import v1LinkReset from './v1/link.reset.json';
import v1LinkSet from './v1/link.set.json';
import v1Redact from './v1/redact.json';
import v1SeatAdd from './v1/seat.add.json';
import v1SeatClaim from './v1/seat.claim.json';
import v1SeatForget from './v1/seat.forget.json';
import v1SeatMerge from './v1/seat.merge.json';
import v1SeatRemove from './v1/seat.remove.json';
import v1SeatSet from './v1/seat.set.json';
import v1SeatUnclaim from './v1/seat.unclaim.json';
import v1Undo from './v1/undo.json';
import v1VersionRestore from './v1/version.restore.json';

/** A frozen op: the payload columns an upcaster reads. */
export type FrozenOp = {
  readonly kind: string;
  readonly entity_kind: string;
  readonly entity_id: string;
  readonly schema_v: number;
  readonly state: Readonly<Record<string, unknown>>;
};

/** A frozen money state, the entity id it was computed for, and the effect it had then. */
export type FrozenState = {
  readonly why: string;
  readonly entity_id: string;
  readonly state: unknown;
  readonly effect: unknown;
};

/** Frozen ops by schema_v, then by kind. */
export const OP_FIXTURES: Readonly<Record<number, Readonly<Record<string, FrozenOp>>>> = {
  1: {
    'group.create': v1GroupCreate,
    'group.set': v1GroupSet,
    'group.delete': v1GroupDelete,
    'group.restore': v1GroupRestore,
    'seat.add': v1SeatAdd,
    'seat.set': v1SeatSet,
    'seat.claim': v1SeatClaim,
    'seat.unclaim': v1SeatUnclaim,
    'seat.remove': v1SeatRemove,
    'seat.merge': v1SeatMerge,
    'seat.forget': v1SeatForget,
    'expense.put': v1ExpensePut,
    'expense.delete': v1ExpenseDelete,
    'comment.add': v1CommentAdd,
    'comment.delete': v1CommentDelete,
    undo: v1Undo,
    'version.restore': v1VersionRestore,
    'device.join': v1DeviceJoin,
    'device.signout': v1DeviceSignout,
    'link.set': v1LinkSet,
    'link.reset': v1LinkReset,
    redact: v1Redact,
    'file.purge': v1FilePurge,
  },
};

/** Frozen money states by engine version, then by name. */
export const ENGINE_STATES: Readonly<Record<number, Readonly<Record<string, FrozenState>>>> = {
  1: {
    'equal-three-way': eng1EqualThreeWay,
    'shares-two-one-one': eng1SharesTwoOneOne,
    'yen-two-way': eng1YenTwoWay,
    'dinar-three-way': eng1DinarThreeWay,
  },
};
