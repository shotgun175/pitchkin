import type { EntityRow, SeatRow } from '@pitchkin/db';
import type { AccountEventKind, EntityKind, OpKind } from '@pitchkin/engine';
import type { Stmt } from '../ports/db';

/** An op to add; g is its group, and state, patch and delta are JSON text. */
export type NewOp = {
  g: string;
  seq: number;
  op_id: string;
  kind: OpKind;
  entity_kind: EntityKind;
  entity_id: string;
  rev: number;
  prev_seq: number | null;
  undoes_seq: number | null;
  actor_seat_id: string | null;
  actor_kind: 'account' | 'guest' | 'system';
  device_id: string | null;
  state: string;
  patch: string | null;
  delta: string | null;
  client_at: number | null;
  created_at: number;
  schema_v: number;
  bundle_id: string | null;
};

/** The columns of a group that a write sets, as they are after it. */
export type GroupAfter = {
  g: string;
  head_seq: number;
  name: string;
  rev: number;
  last_seq: number;
  balances: string;
  link_secret: string | null;
  link_epoch: number;
  /** The epoch that the last reset by an account made: from there the phones that join are counted. */
  join_epoch: number;
  deleted_at: number | null;
  purge_after: number | null;
  last_activity_at: number;
  quota_day: string;
  quota_base_seq: number;
  quota_bytes: number;
  quota_guest_resets: number;
  quota_account_resets: number;
  quota_guest_deletes: number;
  quota_account_deletes: number;
};

/** The head of an entity; the commit adds the time. A change leaves its kind and first seq as they are. */
export type EntityRowIn = Omit<EntityRow, 'updated_at'>;

/**
 * A seat; the commit adds the time it was made. A change sets its name, household, rev and last_seq
 * only: its account, status and merge belong to other work, and the op that made it stays the same.
 */
export type SeatRowIn = Omit<SeatRow, 'created_at'>;

/** A revision that must still be the current one: g the group, e the entity or seat, r the revision. */
export type RevGuard = { g: string; e: string; r: number };

/** Everything one write does, planned beforehand and committed in one batch. */
export type WriteSet = {
  /** The groups it writes to, at the head it was planned on; del 1 lets it land on a deleted group. */
  heads: { g: string; h: number; del: 0 | 1 }[];
  revs: RevGuard[];
  seatRevs: RevGuard[];
  groups: {
    g: string;
    kind: string;
    name: string;
    link_secret: string;
    created_by: string;
    created_at: number;
  }[];
  ops: NewOp[];
  entityInserts: EntityRowIn[];
  entityUpdates: EntityRowIn[];
  seatInserts: SeatRowIn[];
  seatUpdates: SeatRowIn[];
  jobsUp: {
    id: string;
    kind: string;
    due_at: number;
    group_id: string | null;
    ref_id: string | null;
    payload: string | null;
  }[];
  jobsDel: string[];
  /** Account events; k numbers those of one account 1, 2, 3. */
  events: {
    a: string;
    k: number;
    kind: AccountEventKind;
    device_id: string | null;
    payload: string | null;
  }[];
  /** The changes a device made and the bytes they store, for its daily limits. */
  deviceOps: { id: string; day: string; n: number; bytes: number } | null;
  groupsAfter: GroupAfter[];
  /** The groups whose link was reset. */
  endGrants: string[];
  /** Stored ops whose text is redacted, made with redactOp. */
  rewrites: { g: string; s: number; state: string; patch: string | null }[];
  /** Statements of the caller's own, before and after everything else. */
  first: Stmt[];
  last: Stmt[];
};

/** A write that does nothing yet. */
export function emptyWriteSet(): WriteSet {
  return {
    heads: [],
    revs: [],
    seatRevs: [],
    groups: [],
    ops: [],
    entityInserts: [],
    entityUpdates: [],
    seatInserts: [],
    seatUpdates: [],
    jobsUp: [],
    jobsDel: [],
    events: [],
    deviceOps: null,
    groupsAfter: [],
    endGrants: [],
    rewrites: [],
    first: [],
    last: [],
  };
}
