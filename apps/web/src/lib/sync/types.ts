import type {
  AccountEvent,
  AccountSet,
  Effect,
  EntityKind,
  GoneReason,
  GroupState,
  Issue,
  MembershipRow,
  OpRecord,
  PhoneOp,
  RedactState,
  RejectReason,
  SeatView,
  SyncConfig,
} from '@pitchkin/engine';

/** Whose session answered: the device's tag, and the account signed in on it, null for a guest. */
export type Identity = { tag: string; account: string | null };

/** Why a queued item cannot go out as it is; null while it only waits. */
export type OutboxReason =
  | RejectReason
  | GoneReason
  | 'forbidden'
  | 'not_found'
  | 'name_invalid'
  | 'daily_cap'
  | 'conflict'
  | 'identity'
  | null;

/** One change made on this phone that the server does not have yet, as it was made. */
export type OutboxItem = {
  /** The id of its op. */
  id: string;
  /** Its place in the queue, from 1; no two items have the same. */
  n: number;
  /** Its group. */
  g: string;
  op: PhoneOp;
  /** What the op counts toward the weight of a request. */
  weight: number;
  /** Who made it. A null tag means that the phone had not synced yet, or that nobody can say. */
  by: { tag: string | null; account: string | null; seat: string | null };
  queuedAt: number;
  /** How often it was sent; it counts before the request goes, so above 0 it may have landed. */
  tries: number;
  reason: OutboxReason;
  issues?: Issue[];
  /**
   * Typed while nobody could say who was here: `by` is only who the phone took it for. It waits for the
   * next answer of the server, which makes it theirs, or nobody's.
   */
  doubt?: true;
};

/** One group as the phone keeps it. */
export type LocalGroup = {
  id: string;
  /** The group as the last sync listed it. It moves before the rows do. */
  member: MembershipRow;
  /** The last seq of the unbroken run of ops this copy was made from. */
  cursor: number;
  /** The epoch of the rows. */
  epoch: number;
  /** The settings, null until the first page is in. */
  group: GroupState | null;
  /** The op the stored settings come from. */
  groupAt: { rev: number; seq: number } | null;
  /** Null, or where a load goes on: the next page's `after`, '' while page 1 is not stored yet. */
  loading: string | null;
  /**
   * Whether its rows add up to the balances the server has: 'loaded' when a load has just ended and that
   * is still to be seen, 'off' when they did not even then. No load is made for that again at the same
   * epoch, the balances shown are the server's, and the group is 'ok' once the two agree.
   */
  sums: 'ok' | 'loaded' | 'off';
  /** Every redact event seen, by which a late copy of an op is cleaned before it is stored. */
  redactions: { seq: number; r: RedactState }[];
};

/** One bill, payment or comment as the phone keeps it: its latest op's state and what it moves. */
export type LocalEntity = {
  g: string;
  id: string;
  kind: EntityKind;
  rev: number;
  lastSeq: number;
  state: unknown;
  deleted: boolean;
  effect: Effect | null;
};

/** What the phone keeps beside the groups. */
export type SyncMeta = {
  /** Null until the first sync, and after every wipe. */
  identity: Identity | null;
  accountSeq: number;
  accountRev: number;
  config: SyncConfig | null;
  set: AccountSet | null;
  /** The earliest time of the next round. */
  nextAt: number;
  /** How many rounds in a row the server could not serve. */
  backoff: number;
  /** The version of the app that cannot read what the server has, and when it last tried; or null. */
  refresh: { version: string; at: number } | null;
  /**
   * How many queued changes were given up since the app last said so: as somebody else's, or with all else
   * when the phone was signed out for good, also by hand. It counts in the commit that gives them up and
   * outlasts every wipe, so that the warning is not lost with the app.
   */
  discarded: number;
  /** Says that the store was emptied before: whoever typed without a name on the phone may be gone. */
  wiped: boolean;
  /**
   * Says that the phone asked for something that can change who is here, and has not heard since how that
   * ended. It is stored before the request goes, so it outlasts a lost answer and an app that is stopped.
   */
  asked: boolean;
  /**
   * Says that the server has said which groups the one who is here is in, so that a store without a group
   * means that there is none. A sign-in and every wipe take it back.
   */
  listed: boolean;
};

/** The settings of a phone that has not synced yet, and of one that was wiped. */
export const EMPTY_META: Readonly<SyncMeta> = Object.freeze({
  identity: null,
  accountSeq: 0,
  accountRev: 0,
  config: null,
  set: null,
  nextAt: 0,
  backoff: 0,
  refresh: null,
  discarded: 0,
  wiped: false,
  asked: false,
  listed: false,
});

/**
 * One change of the store. Its parts apply in this order: `wipe`, `dropGroups`, `dropEntities`,
 * `dropOps`, then what is put and deleted, then `meta`.
 */
export type Commit = {
  groups?: LocalGroup[];
  /** All the names of each group: the rows take the place of the ones it had. */
  seats?: { g: string; rows: SeatView[] }[];
  entities?: LocalEntity[];
  ops?: OpRecord[];
  /** Deletes the group's cached ops with a seq below the one given. */
  dropOps?: { g: string; below: number }[];
  /** Deletes the group's entities with after < id <= upTo, null being open, whose id is not in keep. */
  dropEntities?: { g: string; after: string | null; upTo: string | null; keep: string[] }[];
  outboxPut?: OutboxItem[];
  outboxDel?: string[];
  /** Deletes everything of a group, and its queued items too unless they are to be kept. */
  dropGroups?: { g: string; keepOutbox: boolean }[];
  /** Files whose bytes are gone; the store forgets what it keeps of them. */
  dropFiles?: string[];
  events?: AccountEvent[];
  meta?: Partial<SyncMeta>;
  /** Empties the store, `meta` included; `keepOutbox` leaves the outbox alone. */
  wipe?: 'all' | 'keepOutbox';
};

/** The phone's own copy. Every read answers copies, so changing one changes nothing stored. */
export interface LocalStore {
  meta(): Promise<SyncMeta>;
  groups(): Promise<LocalGroup[]>;
  group(id: string): Promise<LocalGroup | null>;
  seats(g: string): Promise<SeatView[]>;
  entity(g: string, id: string): Promise<LocalEntity | null>;
  entities(g: string): Promise<LocalEntity[]>;
  /** The cached ops of a group, newest first, below a seq if one is given. */
  ops(g: string, o: { before?: number; limit: number }): Promise<OpRecord[]>;
  /** The cached ops of one entity, oldest first. */
  opsOf(g: string, entityId: string): Promise<OpRecord[]>;
  /** The queue, by `n`. */
  outbox(): Promise<OutboxItem[]>;
  /** The events of the account, newest first. */
  events(o: { limit: number }): Promise<AccountEvent[]>;
  /** Applies a change whole or not at all; once it resolves, the change survives a restart. */
  commit(c: Commit): Promise<void>;
}
