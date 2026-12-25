import type { Db } from '../../../apps/worker/src/ports/db';

/** A row of a group, as far as the simulator looks at it. */
export type GroupRow = {
  id: string;
  name: string;
  head_seq: number;
  rev: number;
  last_seq: number;
  balances: string;
  link_secret: string | null;
  link_epoch: number;
  join_epoch: number;
  epoch: number;
  last_activity_at: number;
  quota_day: string;
  quota_base_seq: number;
  quota_bytes: number;
  quota_guest_resets: number;
  quota_account_resets: number;
  quota_guest_deletes: number;
  quota_account_deletes: number;
  deleted_at: number | null;
  purge_after: number | null;
  purging_at: number | null;
};

/** A name of a group. */
export type SeatRow = {
  group_id: string;
  id: string;
  name: string;
  account_id: string | null;
  household: string | null;
  status: string;
  merged_into: string | null;
  rev: number;
  last_seq: number;
  created_seq: number;
  created_op_id: string;
  claimed_at: number | null;
};

/** The head of a bill or a comment. */
export type EntityRow = {
  group_id: string;
  id: string;
  kind: string;
  rev: number;
  last_seq: number;
  deleted: number;
};

/** The place of a phone in a group as a guest. */
export type GrantRow = {
  device_id: string;
  group_id: string;
  seat_id: string;
  link_epoch: number;
  revoked_at: number | null;
};

/** A phone that was let in. */
export type DeviceRow = {
  id: string;
  account_id: string | null;
  /** The hash of its secret, in hex. */
  secret: string;
  expires_at: number;
  revoked_at: number | null;
};

/** One line of a log, its texts as they are stored. */
export type OpRow = {
  group_id: string;
  seq: number;
  op_id: string;
  kind: string;
  entity_kind: string;
  entity_id: string;
  rev: number;
  prev_seq: number | null;
  undoes_seq: number | null;
  actor_seat_id: string | null;
  actor_kind: string;
  device_id: string | null;
  state: string;
  patch: string | null;
};

/** What the ledger holds at one moment, and the ops that came since the last look. */
export type Snapshot = {
  groups: GroupRow[];
  seats: SeatRow[];
  entities: EntityRow[];
  grants: GrantRow[];
  devices: DeviceRow[];
  /** How many ops each group has, and its last seq. */
  counts: { group_id: string; n: number; last: number }[];
  ops: OpRow[];
};

const LOOK = [
  'SELECT * FROM groups ORDER BY id',
  'SELECT * FROM seats ORDER BY group_id, id',
  'SELECT group_id, id, kind, rev, last_seq, deleted FROM entities ORDER BY group_id, id',
  'SELECT device_id, group_id, seat_id, link_epoch, revoked_at FROM guest_grants ORDER BY device_id, group_id',
  'SELECT id, account_id, lower(hex(secret_hash)) AS secret, expires_at, revoked_at FROM devices ORDER BY id',
  'SELECT group_id, count(*) AS n, max(seq) AS last FROM ops GROUP BY group_id',
] as const;

/** The ops after the seqs of a list, [{g, h}]; of a group that is not in it, all. */
const NEW_OPS = `SELECT o.group_id, o.seq, o.op_id, o.kind, o.entity_kind, o.entity_id, o.rev, o.prev_seq,
  o.undoes_seq, o.actor_seat_id, o.actor_kind, o.device_id, o.state, o.patch
FROM ops o LEFT JOIN json_each(?1) c ON c.value->>'g' = o.group_id
WHERE o.seq > coalesce(c.value->>'h', 0) ORDER BY o.group_id, o.seq`;

/** Looks at the whole ledger, and at the ops after the heads that are known. */
export async function look(db: Db, heads: ReadonlyMap<string, number>): Promise<Snapshot> {
  const known = JSON.stringify([...heads].map(([g, h]) => ({ g, h })));
  const answers = await db.batch([
    ...LOOK.map((sql) => ({ sql, params: [] })),
    { sql: NEW_OPS, params: [known] },
  ]);
  const [groups, seats, entities, grants, devices, counts, ops] = answers.map(({ rows }) => rows);
  return { groups, seats, entities, grants, devices, counts, ops } as unknown as Snapshot;
}

/** The statements that empty what people write, children first. */
const EMPTY = [
  'DELETE FROM jobs',
  'DELETE FROM counters',
  'DELETE FROM account_events',
  'DELETE FROM guest_grants',
  'DELETE FROM entities',
  'DELETE FROM ops',
  'DELETE FROM seats',
  'DELETE FROM groups',
  'DELETE FROM devices',
  'DELETE FROM recovery_codes',
  'DELETE FROM invites',
  'DELETE FROM auth_links',
  'DELETE FROM accounts',
] as const;

/** The statements of a shelf: they make it, put the ledger on it, and put it in the ledger's place. */
type Shelf = Record<'make' | 'fill' | 'bringBack', readonly string[]>;

/**
 * Where two backups are kept: a table beside each one that a story can change, parents first. With two of
 * them a restore can be undone.
 */
const SHELVES: readonly [Shelf, Shelf] = [
  {
    make: [
      'CREATE TABLE IF NOT EXISTS kept_accounts AS SELECT * FROM accounts WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_auth_links AS SELECT * FROM auth_links WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_invites AS SELECT * FROM invites WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_recovery_codes AS SELECT * FROM recovery_codes WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_devices AS SELECT * FROM devices WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_groups AS SELECT * FROM groups WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_seats AS SELECT * FROM seats WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_ops AS SELECT * FROM ops WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_entities AS SELECT * FROM entities WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_guest_grants AS SELECT * FROM guest_grants WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_account_events AS SELECT * FROM account_events WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_counters AS SELECT * FROM counters WHERE 0',
      'CREATE TABLE IF NOT EXISTS kept_jobs AS SELECT * FROM jobs WHERE 0',
    ],
    fill: [
      'DELETE FROM kept_accounts',
      'DELETE FROM kept_auth_links',
      'DELETE FROM kept_invites',
      'DELETE FROM kept_recovery_codes',
      'DELETE FROM kept_devices',
      'DELETE FROM kept_groups',
      'DELETE FROM kept_seats',
      'DELETE FROM kept_ops',
      'DELETE FROM kept_entities',
      'DELETE FROM kept_guest_grants',
      'DELETE FROM kept_account_events',
      'DELETE FROM kept_counters',
      'DELETE FROM kept_jobs',
      'INSERT INTO kept_accounts SELECT * FROM accounts',
      'INSERT INTO kept_auth_links SELECT * FROM auth_links',
      'INSERT INTO kept_invites SELECT * FROM invites',
      'INSERT INTO kept_recovery_codes SELECT * FROM recovery_codes',
      'INSERT INTO kept_devices SELECT * FROM devices',
      'INSERT INTO kept_groups SELECT * FROM groups',
      'INSERT INTO kept_seats SELECT * FROM seats',
      'INSERT INTO kept_ops SELECT * FROM ops',
      'INSERT INTO kept_entities SELECT * FROM entities',
      'INSERT INTO kept_guest_grants SELECT * FROM guest_grants',
      'INSERT INTO kept_account_events SELECT * FROM account_events',
      'INSERT INTO kept_counters SELECT * FROM counters',
      'INSERT INTO kept_jobs SELECT * FROM jobs',
    ],
    bringBack: [
      'INSERT INTO accounts SELECT * FROM kept_accounts',
      'INSERT INTO auth_links SELECT * FROM kept_auth_links',
      'INSERT INTO invites SELECT * FROM kept_invites',
      'INSERT INTO recovery_codes SELECT * FROM kept_recovery_codes',
      'INSERT INTO devices SELECT * FROM kept_devices',
      'INSERT INTO groups SELECT * FROM kept_groups',
      'INSERT INTO seats SELECT * FROM kept_seats',
      'INSERT INTO ops SELECT * FROM kept_ops',
      'INSERT INTO entities SELECT * FROM kept_entities',
      'INSERT INTO guest_grants SELECT * FROM kept_guest_grants',
      'INSERT INTO account_events SELECT * FROM kept_account_events',
      'INSERT INTO counters SELECT * FROM kept_counters',
      'INSERT INTO jobs SELECT * FROM kept_jobs',
    ],
  },
  {
    make: [
      'CREATE TABLE IF NOT EXISTS spare_accounts AS SELECT * FROM accounts WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_auth_links AS SELECT * FROM auth_links WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_invites AS SELECT * FROM invites WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_recovery_codes AS SELECT * FROM recovery_codes WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_devices AS SELECT * FROM devices WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_groups AS SELECT * FROM groups WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_seats AS SELECT * FROM seats WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_ops AS SELECT * FROM ops WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_entities AS SELECT * FROM entities WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_guest_grants AS SELECT * FROM guest_grants WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_account_events AS SELECT * FROM account_events WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_counters AS SELECT * FROM counters WHERE 0',
      'CREATE TABLE IF NOT EXISTS spare_jobs AS SELECT * FROM jobs WHERE 0',
    ],
    fill: [
      'DELETE FROM spare_accounts',
      'DELETE FROM spare_auth_links',
      'DELETE FROM spare_invites',
      'DELETE FROM spare_recovery_codes',
      'DELETE FROM spare_devices',
      'DELETE FROM spare_groups',
      'DELETE FROM spare_seats',
      'DELETE FROM spare_ops',
      'DELETE FROM spare_entities',
      'DELETE FROM spare_guest_grants',
      'DELETE FROM spare_account_events',
      'DELETE FROM spare_counters',
      'DELETE FROM spare_jobs',
      'INSERT INTO spare_accounts SELECT * FROM accounts',
      'INSERT INTO spare_auth_links SELECT * FROM auth_links',
      'INSERT INTO spare_invites SELECT * FROM invites',
      'INSERT INTO spare_recovery_codes SELECT * FROM recovery_codes',
      'INSERT INTO spare_devices SELECT * FROM devices',
      'INSERT INTO spare_groups SELECT * FROM groups',
      'INSERT INTO spare_seats SELECT * FROM seats',
      'INSERT INTO spare_ops SELECT * FROM ops',
      'INSERT INTO spare_entities SELECT * FROM entities',
      'INSERT INTO spare_guest_grants SELECT * FROM guest_grants',
      'INSERT INTO spare_account_events SELECT * FROM account_events',
      'INSERT INTO spare_counters SELECT * FROM counters',
      'INSERT INTO spare_jobs SELECT * FROM jobs',
    ],
    bringBack: [
      'INSERT INTO accounts SELECT * FROM spare_accounts',
      'INSERT INTO auth_links SELECT * FROM spare_auth_links',
      'INSERT INTO invites SELECT * FROM spare_invites',
      'INSERT INTO recovery_codes SELECT * FROM spare_recovery_codes',
      'INSERT INTO devices SELECT * FROM spare_devices',
      'INSERT INTO groups SELECT * FROM spare_groups',
      'INSERT INTO seats SELECT * FROM spare_seats',
      'INSERT INTO ops SELECT * FROM spare_ops',
      'INSERT INTO entities SELECT * FROM spare_entities',
      'INSERT INTO guest_grants SELECT * FROM spare_guest_grants',
      'INSERT INTO account_events SELECT * FROM spare_account_events',
      'INSERT INTO counters SELECT * FROM spare_counters',
      'INSERT INTO jobs SELECT * FROM spare_jobs',
    ],
  },
];

/** Statements without values, as one batch. */
const all = (list: readonly string[]): { sql: string; params: [] }[] =>
  list.map((sql) => ({ sql, params: [] }));

/**
 * What the server notes of a day and of itself. The days of all stories are the same ones, so with the rows
 * of enough stories before it the jobs of a story would wait, and nothing would be erased in it.
 */
const NOTES = [
  'DELETE FROM usage_daily',
  "DELETE FROM meta WHERE key NOT IN ('environment', 'firebase_issuer', 'app_origin', 'schema_version')",
] as const;

/** Makes the ledger empty for a new story, but for the rows that say what it is and which environment. */
export const emptyAll = async (db: Db): Promise<void> =>
  void (await db.batch(all([...EMPTY, ...NOTES])));

/** Puts a backup of the whole ledger on a shelf; the one that was there is gone. */
export async function keep(db: Db, shelf: 0 | 1): Promise<void> {
  await db.batch(all(SHELVES[shelf].make));
  await db.batch(all(SHELVES[shelf].fill));
}

/** Puts the backup of a shelf in the place of the ledger, as a restore of the database does. */
export const bringBack = async (db: Db, shelf: 0 | 1): Promise<void> =>
  void (await db.batch(all([...EMPTY, ...SHELVES[shelf].bringBack])));
