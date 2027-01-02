import type {
  AccountRow,
  DeviceRow,
  EntityRow,
  GroupRow,
  GuestGrantRow,
  InviteRow,
  OpRow,
  PasskeyRow,
  RecoveryCodeRow,
  SeatRow,
} from './rows';

/**
 * The kinds of jobs that do a lot at once, of which a run takes one. leaseJobs, noteRun and the indexes
 * jobs_heavy and jobs_light repeat the list, since SQLite uses such an index only for the same words.
 */
export const HEAVY_KINDS = ['purge_group', 'purge_account', 'bulk', 'filepurge'] as const;

/**
 * The ledger's hot statements (spec 7.1, 10, 12.4): the reads and counter writes every sync,
 * bootstrap, sign-in and dispatcher run makes. Each binds numbered parameters, a set of ids as one
 * JSON array read through json_each, so neither the statement count nor the parameter count grows
 * with groups, people or items (T4). The Worker runs them; the EXPLAIN QUERY PLAN test proves
 * each reaches its rows through a key or one of the named indexes, never a scan of a table.
 */
export const HOT_STATEMENTS = {
  /** A group's head for the write guard and the sync response. */
  groupHead:
    'SELECT id, kind, name, head_seq, rev, last_seq, balances, link_secret, link_epoch, join_epoch, epoch, deleted_at, purge_after, purging_at, quota_day, quota_base_seq, quota_bytes, quota_guest_resets, quota_account_resets, quota_guest_deletes, quota_account_deletes, bulk_job, receipt_bytes FROM groups WHERE id = ?1',
  /** A group's seats, for membership and the removal guard. */
  seatsOfGroup:
    'SELECT id, name, account_id, household, status, merged_into, rev, last_seq FROM seats WHERE group_id = ?1',
  /** An account by id. */
  accountById:
    'SELECT id, display_name, email, role, status, session_epoch, rev, event_seq FROM accounts WHERE id = ?1',
  /** The account a login of another service belongs to, read with the link in one step. */
  authLink: `SELECT a.id AS account_id, a.display_name, a.role, a.status, a.session_epoch, a.event_seq, a.pw_updated_at
FROM auth_links l JOIN accounts a ON a.id = l.account_id
WHERE l.issuer = ?1 AND l.subject = ?2`,
  /** A passkey by credential id, and the account it opens, read in one step. */
  passkeyById: `SELECT a.id AS account_id, a.display_name, a.role, a.status, a.session_epoch, a.event_seq,
  p.public_key, p.sign_count, p.created_at
FROM passkeys p JOIN accounts a ON a.id = p.account_id WHERE p.credential_id = ?1`,
  /** An account's passkeys, through passkeys_account. */
  passkeysOfAccount:
    'SELECT credential_id, label, backed_up, last_used_at FROM passkeys WHERE account_id = ?1',
  /** A recovery code by its hash, and the account it opens, read in one step. */
  codeByHash: `SELECT a.id AS account_id, a.display_name, a.role, a.status, a.session_epoch, a.event_seq, c.used_at
FROM recovery_codes c JOIN accounts a ON a.id = c.account_id WHERE c.code_hash = ?1`,
  /**
   * An invite, whether its creator may still invite, and the names it is bound to. One of a group that is
   * being erased is not there, as nothing else of the group is.
   */
  inviteById: `SELECT i.secret_hash, i.created_by, i.group_id, i.seat_id, i.expires_at, i.used_at, i.revoked_at,
  a.status AS creator_status, g.name AS group_name, s.name AS seat_name
FROM invites i JOIN accounts a ON a.id = i.created_by LEFT JOIN groups g ON g.id = i.group_id
  LEFT JOIN seats s ON s.group_id = i.group_id AND s.id = i.seat_id
WHERE i.id = ?1 AND g.purging_at IS NULL`,
  /** The meta facts the Worker checks at start. */
  metaRead: 'SELECT key, value FROM meta WHERE key IN (SELECT value FROM json_each(?1))',
  /** The device a cookie names, with what the session check needs of its account. */
  sessionRead: `SELECT d.id, d.secret_hash, d.kind, d.account_id, d.session_epoch, d.auth_at, d.label,
  d.locale, d.last_seen_at, d.expires_at, d.revoked_at, d.push_endpoint, d.ops_day, d.ops_n,
  d.ops_bytes, d.rows_day, d.rows_n, a.status, a.role, a.display_name, a.session_epoch AS account_epoch, a.rev AS account_rev,
  a.event_seq
FROM devices d LEFT JOIN accounts a ON a.id = d.account_id
WHERE d.id = ?1`,
  /**
   * Every group of a caller: ?1 the device, ?2 its account or null. An account has the active names it
   * claimed; a guest has the grants of the current link whose name is active and unclaimed.
   *
   * What makes the place of a guest a live one is written out once more in membershipOne, clearEndedPush,
   * clearOrphanPush, storePush and dormantGroups. Whoever changes it changes all six.
   */
  membership: `SELECT g.id, g.kind, g.name, g.head_seq, g.rev, g.last_seq, g.balances, g.link_secret, g.link_epoch,
  g.join_epoch, g.epoch, g.deleted_at, g.purge_after, g.quota_day, g.quota_base_seq,
  g.quota_bytes, g.quota_guest_resets, g.quota_account_resets,
  g.quota_guest_deletes, g.quota_account_deletes, g.bulk_job, s.id AS seat_id, 'account' AS via
FROM seats s JOIN groups g ON g.id = s.group_id
WHERE s.account_id = ?2 AND s.status = 'active' AND g.purging_at IS NULL
UNION ALL
SELECT g.id, g.kind, g.name, g.head_seq, g.rev, g.last_seq, g.balances, g.link_secret, g.link_epoch,
  g.join_epoch, g.epoch, g.deleted_at, g.purge_after, g.quota_day, g.quota_base_seq,
  g.quota_bytes, g.quota_guest_resets, g.quota_account_resets,
  g.quota_guest_deletes, g.quota_account_deletes, g.bulk_job, s.id, 'guest'
FROM guest_grants gg JOIN groups g ON g.id = gg.group_id
JOIN seats s ON s.group_id = gg.group_id AND s.id = gg.seat_id
WHERE gg.device_id = ?1 AND gg.revoked_at IS NULL AND gg.link_epoch = g.link_epoch
  AND s.status = 'active' AND s.account_id IS NULL AND g.purging_at IS NULL`,
  /**
   * The same for one group, ?3, at the cost of one name: the index on accounts has the group as well,
   * so neither the names of the group nor the groups of the account are gone through. It has the rule of a
   * live place too: see membership.
   */
  membershipOne: `SELECT g.id, g.kind, g.name, g.head_seq, g.rev, g.last_seq, g.balances, g.link_secret, g.link_epoch,
  g.join_epoch, g.epoch, g.deleted_at, g.purge_after, g.quota_day, g.quota_base_seq,
  g.quota_bytes, g.quota_guest_resets, g.quota_account_resets,
  g.quota_guest_deletes, g.quota_account_deletes, g.bulk_job, s.id AS seat_id, 'account' AS via
FROM seats s JOIN groups g ON g.id = s.group_id
WHERE s.account_id = ?2 AND s.group_id = ?3 AND g.id = ?3 AND s.status = 'active' AND g.purging_at IS NULL
UNION ALL
SELECT g.id, g.kind, g.name, g.head_seq, g.rev, g.last_seq, g.balances, g.link_secret, g.link_epoch,
  g.join_epoch, g.epoch, g.deleted_at, g.purge_after, g.quota_day, g.quota_base_seq,
  g.quota_bytes, g.quota_guest_resets, g.quota_account_resets,
  g.quota_guest_deletes, g.quota_account_deletes, g.bulk_job, s.id, 'guest'
FROM guest_grants gg JOIN groups g ON g.id = gg.group_id
JOIN seats s ON s.group_id = gg.group_id AND s.id = gg.seat_id
WHERE gg.device_id = ?1 AND gg.group_id = ?3 AND g.id = ?3 AND gg.revoked_at IS NULL
  AND gg.link_epoch = g.link_epoch AND s.status = 'active' AND s.account_id IS NULL
  AND g.purging_at IS NULL`,
  /**
   * Why each of some groups is no longer the caller's: ?1 group ids, ?2 the device, ?3 its account or
   * null. One row for each id, also for a group that does not exist. The account's name is found as in
   * membershipOne, so a group that is not the caller's costs the same few rows however many names it has.
   */
  goneReasons: `SELECT c.value AS group_id, g.purging_at, g.link_epoch, gg.seat_id, gg.link_epoch AS grant_epoch,
  gg.revoked_at, s.status AS seat_status, s.account_id AS seat_account, own.status AS own_status
FROM json_each(?1) AS c
LEFT JOIN groups g ON g.id = c.value
LEFT JOIN guest_grants gg ON gg.device_id = ?2 AND gg.group_id = c.value
LEFT JOIN seats s ON s.group_id = gg.group_id AND s.id = gg.seat_id
LEFT JOIN seats own ON own.group_id = c.value AND own.id = (
  SELECT id FROM seats WHERE account_id = ?3 AND group_id = c.value LIMIT 1)`,
  /** The heads of some groups, each with its creator and the op id that created it. */
  groupsByIds: `SELECT g.id, g.head_seq, g.rev, g.deleted_at, g.purging_at, g.created_by, o.op_id AS first_op_id
FROM groups g LEFT JOIN ops o ON o.group_id = g.id AND o.seq = 1
WHERE g.id IN (SELECT value FROM json_each(?1))`,
  /**
   * How many grants of the current link each of some groups has. It goes to them by the group and the
   * link, so that the guests of the links before, who stay as long as their phones, cost nothing.
   */
  grantCounts: `SELECT g.id AS group_id, (
  SELECT count(*) FROM guest_grants gg
  WHERE gg.group_id = g.id AND gg.link_epoch = g.link_epoch AND gg.revoked_at IS NULL) AS n
FROM groups g WHERE g.id IN (SELECT value FROM json_each(?1))`,
  /**
   * A pull page over [{g, lo, hi}]: each group's ops above lo and up to hi, at most ?2 in all, the
   * groups in the order of the list and the seqs ascending. Every hi has to be above its lo.
   *
   * This page and the three below also end by the bytes of state, patch and delta: the op that passes
   * the limit, here ?3, is the last one, so nobody can make a page too large to be read, and a reader
   * still sees that there are more. Each goes from one op to the next by its key and stops there, so a
   * page of a few large ops costs a few rows. That needs a history without gaps: the ops of a group
   * have the seqs from 1 to its head. A sum over the whole page would read all of it first.
   */
  pull: `WITH RECURSIVE page AS (
  SELECT 0 AS before, 0 AS k, o.* FROM ops o
  WHERE o.group_id = ?1->0->>'g' AND o.seq = (?1->0->>'lo') + 1
  UNION ALL
  SELECT page.before + octet_length(page.state) + coalesce(octet_length(page.patch), 0)
    + coalesce(octet_length(page.delta), 0), page.k + (page.seq = ?1->page.k->>'hi'), n.*
  FROM page CROSS JOIN ops n ON n.group_id = ?1->(page.k + (page.seq = ?1->page.k->>'hi'))->>'g'
    AND n.seq = 1 + CASE page.seq WHEN ?1->page.k->>'hi' THEN ?1->(page.k + 1)->>'lo' ELSE page.seq END
  WHERE page.before + octet_length(page.state) + coalesce(octet_length(page.patch), 0)
    + coalesce(octet_length(page.delta), 0) <= ?3
  LIMIT ?2)
SELECT group_id, seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq,
  actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at, schema_v, redacted_at
FROM page`,
  /** The entities a write names, [{g, e}], each with its current op and the op id that created it. */
  writeEntities: `SELECT e.group_id, e.id, e.kind, e.rev, e.last_seq, e.last_op_id, e.created_seq, e.deleted, e.effect,
  e.file_ids, e.parent_id, o.kind AS op_kind, o.state, o.patch, o.delta, o.prev_seq, o.undoes_seq, o.actor_seat_id,
  o.actor_kind, o.device_id, o.client_at, o.created_at, o.schema_v, o.redacted_at, o.bundle_id,
  f.op_id AS created_op_id
FROM json_each(?1) AS c
CROSS JOIN entities e ON e.group_id = c.value->>'g' AND e.id = c.value->>'e'
CROSS JOIN ops o ON o.group_id = e.group_id AND o.seq = e.last_seq
CROSS JOIN ops f ON f.group_id = e.group_id AND f.seq = e.created_seq`,
  /** Every seat of some groups. */
  writeSeats: `SELECT s.group_id, s.id, s.name, s.account_id, s.household, s.status, s.merged_into, s.rev,
  s.last_seq, s.created_seq, s.created_op_id, s.claimed_at, s.created_at
FROM json_each(?1) AS c CROSS JOIN seats s ON s.group_id = c.value`,
  /**
   * The names of a group that are in use: what a peek shows and what a new name is counted with, however
   * many names have left the group. They are read from the index alone.
   */
  activeSeats: `SELECT id, name, account_id FROM seats WHERE group_id = ?1 AND status = 'active'`,
  /**
   * What a join has to know of the names of a group ?1, in use or not: the one it asks for, ?2, the one
   * its device ?3 has or had, and the one its account ?4 claimed; the last two may be null. A few rows
   * however many names there are. The same name may come more than once.
   */
  joinSeats: `SELECT id, name, account_id, status FROM seats WHERE group_id = ?1 AND id = ?2
UNION ALL
SELECT s.id, s.name, s.account_id, s.status
FROM guest_grants gg JOIN seats s ON s.group_id = gg.group_id AND s.id = gg.seat_id
WHERE gg.device_id = ?3 AND gg.group_id = ?1
UNION ALL
SELECT id, name, account_id, status FROM seats WHERE account_id = ?4 AND group_id = ?1`,
  /** Single seats, [{g, e}], for an op that needs to know of its own name only. */
  writeSeatsAt: `SELECT s.group_id, s.id, s.name, s.account_id, s.household, s.status, s.merged_into, s.rev,
  s.last_seq, s.created_seq, s.created_op_id, s.claimed_at, s.created_at
FROM json_each(?1) AS c
CROSS JOIN seats s ON s.group_id = c.value->>'g' AND s.id = c.value->>'e'`,
  /** The current op of some groups, [{g, s}] with s the group's last_seq. */
  writeGroups: `SELECT o.group_id, o.seq, o.op_id, o.bundle_id, o.kind, o.entity_kind, o.entity_id, o.rev,
  o.prev_seq, o.undoes_seq, o.actor_seat_id, o.actor_kind, o.device_id, o.state, o.patch,
  o.delta, o.client_at, o.created_at, o.schema_v, o.redacted_at
FROM json_each(?1) AS c
CROSS JOIN ops o ON o.group_id = c.value->>'g' AND o.seq = c.value->>'s' AND o.entity_kind = 'group'`,
  /** Whole ops at exact seqs, [{g, s}], for undo and restore. */
  opsAt: `SELECT o.group_id, o.seq, o.op_id, o.bundle_id, o.kind, o.entity_kind, o.entity_id, o.rev,
  o.prev_seq, o.undoes_seq, o.actor_seat_id, o.actor_kind, o.device_id, o.state, o.patch,
  o.delta, o.client_at, o.created_at, o.schema_v, o.redacted_at
FROM json_each(?1) AS c
CROSS JOIN ops o ON o.group_id = c.value->>'g' AND o.seq = c.value->>'s'`,
  /**
   * The ops of some entities since a revision, [{g, s, b}]: the prev_seq chain from seq s down to
   * revision b + 1, at most 400 rows and about ?2 bytes in all, the entities taking turns. The op at s
   * always comes. Of too many rows the oldest are left out, because the chain is walked from its head;
   * of too many bytes the newest, because a phone looks for its own op next to its base.
   */
  sinceBase: `WITH RECURSIVE chain (g, seq, b, own) AS (
  SELECT c.value->>'g', c.value->>'s', c.value->>'b', 1 FROM json_each(?1) AS c
  UNION ALL
  SELECT chain.g, o.prev_seq, chain.b, 0 FROM chain
  CROSS JOIN ops o ON o.group_id = chain.g AND o.seq = chain.seq
  WHERE o.prev_seq IS NOT NULL AND o.rev > chain.b + 1
  LIMIT 400),
sized (g, seq, own, before) AS (
  SELECT g, seq, own, sum(bytes) OVER (
    ORDER BY steps, g, seq ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
  FROM (
    SELECT chain.g, chain.seq, chain.own, o.rev - chain.b AS steps, octet_length(o.state)
      + coalesce(octet_length(o.patch), 0) + coalesce(octet_length(o.delta), 0) AS bytes
    FROM chain CROSS JOIN ops o ON o.group_id = chain.g AND o.seq = chain.seq WHERE o.rev > chain.b))
SELECT p.group_id, p.seq, p.op_id, p.bundle_id, p.kind, p.entity_kind, p.entity_id, p.rev,
  p.prev_seq, p.undoes_seq, p.actor_seat_id, p.actor_kind, p.device_id, p.state, p.patch,
  p.delta, p.client_at, p.created_at, p.schema_v, p.redacted_at
FROM sized CROSS JOIN ops p ON p.group_id = sized.g AND p.seq = sized.seq
WHERE sized.own = 1 OR coalesce(sized.before, 0) <= ?2`,
  /**
   * The guards insert a 0, which the table's CHECK refuses, only when what the write was planned
   * on is no longer true; the batch then rolls back whole. They never leave a row. Heads are
   * [{g, h, del}]. Without a g or an h the guard refuses; only a del of 1 lets the write land on a
   * deleted group, and on any other group del counts for nothing.
   */
  guardHeads: `INSERT INTO batch_guard (ok)
SELECT 0 FROM json_each(?1) AS c LEFT JOIN groups g ON g.id = c.value->>'g'
WHERE g.id IS NULL OR g.head_seq IS NOT c.value->>'h' OR g.purging_at IS NOT NULL
  OR (g.deleted_at IS NOT NULL AND c.value->>'del' IS NOT 1)`,
  /** Entity revisions, [{g, e, r}]. */
  guardRevs: `INSERT INTO batch_guard (ok)
SELECT 0 FROM json_each(?1) AS c
LEFT JOIN entities e ON e.group_id = c.value->>'g' AND e.id = c.value->>'e'
WHERE e.rev IS NOT c.value->>'r'`,
  /** Seat revisions, [{g, e, r}]. */
  guardSeatRevs: `INSERT INTO batch_guard (ok)
SELECT 0 FROM json_each(?1) AS c
LEFT JOIN seats s ON s.group_id = c.value->>'g' AND s.id = c.value->>'e'
WHERE s.rev IS NOT c.value->>'r'`,
  /** Which of some ids are those of accounts. */
  accountsByIds: 'SELECT id FROM accounts WHERE id IN (SELECT value FROM json_each(?1))',
  /**
   * Refuses new groups whose ids, a list, are those of accounts: a phone chooses the id of a group, and
   * files and counters are kept under the id of their owner, which is a group or an account.
   */
  guardNewGroups: `INSERT INTO batch_guard (ok) SELECT 0 FROM accounts
WHERE id IN (SELECT value FROM json_each(?1))`,
  /** New groups, [{g, kind, name, link_secret, created_by, created_at}]; updateGroups sets the rest. */
  insertGroups: `INSERT INTO groups (id, kind, name, link_secret, created_by, created_at, last_activity_at)
SELECT c.value->>'g', c.value->>'kind', c.value->>'name', c.value->>'link_secret',
  c.value->>'created_by', c.value->>'created_at', c.value->>'created_at'
FROM json_each(?1) AS c`,
  /** New ops, by column name but g for the group; state, patch and delta are JSON text. */
  insertOps: `INSERT INTO ops (group_id, seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq,
  actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at, schema_v)
SELECT c.value->>'g', c.value->>'seq', c.value->>'op_id', c.value->>'bundle_id', c.value->>'kind',
  c.value->>'entity_kind', c.value->>'entity_id', c.value->>'rev', c.value->>'prev_seq',
  c.value->>'undoes_seq', c.value->>'actor_seat_id', c.value->>'actor_kind', c.value->>'device_id',
  c.value->>'state', c.value->>'patch', c.value->>'delta', c.value->>'client_at',
  c.value->>'created_at', c.value->>'schema_v'
FROM json_each(?1) AS c`,
  /** Rewrites stored ops for a redaction, [{g, s, state, patch}] at ?2: the only change ops ever get. */
  rewriteOps: `UPDATE ops SET state = c.value->>'state', patch = c.value->>'patch', redacted_at = ?2
FROM json_each(?1) AS c WHERE ops.group_id = c.value->>'g' AND ops.seq = c.value->>'s'`,
  /** New entity heads, by column name; effect and file_ids are JSON text. */
  insertEntities: `INSERT INTO entities (group_id, id, kind, rev, last_seq, last_op_id, created_seq, deleted, effect, file_ids,
  parent_id, updated_at)
SELECT c.value->>'group_id', c.value->>'id', c.value->>'kind', c.value->>'rev', c.value->>'last_seq',
  c.value->>'last_op_id', c.value->>'created_seq', c.value->>'deleted', c.value->>'effect',
  c.value->>'file_ids', c.value->>'parent_id', c.value->>'updated_at'
FROM json_each(?1) AS c`,
  /** Changed entity heads, by column name; an entity's kind and first seq never change. */
  updateEntities: `UPDATE entities SET rev = c.value->>'rev', last_seq = c.value->>'last_seq',
  last_op_id = c.value->>'last_op_id', deleted = c.value->>'deleted', effect = c.value->>'effect',
  file_ids = c.value->>'file_ids', parent_id = c.value->>'parent_id', updated_at = c.value->>'updated_at'
FROM json_each(?1) AS c
WHERE entities.group_id = c.value->>'group_id' AND entities.id = c.value->>'id'`,
  /** New seats, by column name. */
  insertSeats: `INSERT INTO seats (group_id, id, name, account_id, household, status, merged_into, rev, last_seq,
  created_seq, created_op_id, claimed_at, created_at)
SELECT c.value->>'group_id', c.value->>'id', c.value->>'name', c.value->>'account_id',
  c.value->>'household', c.value->>'status', c.value->>'merged_into', c.value->>'rev',
  c.value->>'last_seq', c.value->>'created_seq', c.value->>'created_op_id', c.value->>'claimed_at',
  c.value->>'created_at'
FROM json_each(?1) AS c`,
  /**
   * Changed seats, by column name. A seat's account, status and merge, and the op that made it, are not
   * this statement's to change.
   */
  updateSeats: `UPDATE seats SET name = c.value->>'name', household = c.value->>'household', rev = c.value->>'rev',
  last_seq = c.value->>'last_seq'
FROM json_each(?1) AS c WHERE seats.group_id = c.value->>'group_id' AND seats.id = c.value->>'id'`,
  /** Written groups, by column name but g for the group, last in a batch. */
  updateGroups: `UPDATE groups SET head_seq = c.value->>'head_seq', name = c.value->>'name', rev = c.value->>'rev',
  last_seq = c.value->>'last_seq', balances = c.value->>'balances',
  link_secret = c.value->>'link_secret', link_epoch = c.value->>'link_epoch', join_epoch = c.value->>'join_epoch',
  deleted_at = c.value->>'deleted_at', purge_after = c.value->>'purge_after',
  last_activity_at = c.value->>'last_activity_at', quota_day = c.value->>'quota_day',
  quota_base_seq = c.value->>'quota_base_seq', quota_bytes = c.value->>'quota_bytes',
  quota_guest_resets = c.value->>'quota_guest_resets',
  quota_account_resets = c.value->>'quota_account_resets',
  quota_guest_deletes = c.value->>'quota_guest_deletes',
  quota_account_deletes = c.value->>'quota_account_deletes'
FROM json_each(?1) AS c WHERE groups.id = c.value->>'g'`,
  /**
   * New jobs, by column name; one already waiting stays as it is, so work coalesces. One that a run has
   * right now may be past what is new, so it takes the new time and runs once more: its lease ends, and
   * nothing that run then does to the row matches it.
   */
  upsertJobs: `INSERT INTO jobs (id, kind, due_at, group_id, ref_id, payload, created_at)
SELECT c.value->>'id', c.value->>'kind', c.value->>'due_at', c.value->>'group_id', c.value->>'ref_id',
  c.value->>'payload', c.value->>'created_at'
FROM json_each(?1) AS c WHERE true
ON CONFLICT (id) DO UPDATE SET locked_until = NULL, due_at = excluded.due_at, payload = excluded.payload
WHERE jobs.locked_until IS NOT NULL`,
  /** New jobs, by column name, but for those there are: what needs doing once a day or an hour. */
  insertJobs: `INSERT INTO jobs (id, kind, due_at, payload, created_at)
SELECT c.value->>'id', c.value->>'kind', c.value->>'due_at', c.value->>'payload', c.value->>'created_at'
FROM json_each(?1) AS c WHERE true
ON CONFLICT (id) DO NOTHING`,
  /** Deletes the jobs a write cancels, by id. */
  deleteJobs: 'DELETE FROM jobs WHERE id IN (SELECT value FROM json_each(?1))',
  /**
   * New account events, [{a, k, kind, device_id, payload, created_at}], numbered k = 1, 2, 3 after the
   * account's last one; an account that is gone is skipped. bumpEventSeq must follow with the same list.
   */
  insertEvents: `INSERT INTO account_events (account_id, seq, kind, device_id, payload, created_at)
SELECT a.id, a.event_seq + (c.value->>'k'), c.value->>'kind', c.value->>'device_id',
  c.value->>'payload', c.value->>'created_at'
FROM json_each(?1) AS c CROSS JOIN accounts a ON a.id = c.value->>'a'`,
  /** Moves each account's event_seq past the events just added. */
  bumpEventSeq: `WITH added (a, k) AS MATERIALIZED (
  SELECT c.value->>'a', max(c.value->>'k') FROM json_each(?1) AS c GROUP BY 1)
UPDATE accounts SET event_seq = event_seq + added.k FROM added WHERE accounts.id = added.a`,
  /**
   * Drops the notice settings of the grants that a link reset ended in some groups: those of the link
   * before the current one. A reset moves the link by one and runs this in the same write, so the
   * grants of older links were ended by the resets before it, and are not read again.
   */
  endGrants: `UPDATE guest_grants SET notify = NULL
WHERE (group_id, link_epoch) IN (
    SELECT g.id, g.link_epoch - 1 FROM json_each(?1) AS c CROSS JOIN groups g ON g.id = c.value)
  AND notify IS NOT NULL`,
  /**
   * Clears the push subscription of the guest devices whose grant a link reset ended in some groups,
   * and that have no live grant left anywhere: live is what membership counts, whose rule is repeated
   * here and in the others that membership names. Like endGrants it looks at the grants of the link
   * before the current one only.
   */
  clearEndedPush: `UPDATE devices SET push_endpoint = NULL, push_p256dh = NULL, push_auth = NULL
WHERE id IN (
    SELECT gg.device_id FROM json_each(?1) AS c CROSS JOIN groups ended ON ended.id = c.value
    CROSS JOIN guest_grants gg ON gg.group_id = ended.id AND gg.link_epoch = ended.link_epoch - 1)
  AND account_id IS NULL AND push_endpoint IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM guest_grants live JOIN groups g ON g.id = live.group_id
    JOIN seats s ON s.group_id = live.group_id AND s.id = live.seat_id
    WHERE live.device_id = devices.id AND live.revoked_at IS NULL AND live.link_epoch = g.link_epoch
      AND s.status = 'active' AND s.account_id IS NULL AND g.purging_at IS NULL)`,
  /**
   * Clears the push subscription of the guest devices with a grant in some groups that have no live
   * grant left, there or anywhere: live is what membership counts, whose rule is repeated here and in
   * the others that membership names.
   */
  clearOrphanPush: `UPDATE devices SET push_endpoint = NULL, push_p256dh = NULL, push_auth = NULL
WHERE id IN (
    SELECT gg.device_id FROM guest_grants gg WHERE gg.group_id IN (SELECT value FROM json_each(?1)))
  AND account_id IS NULL AND push_endpoint IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM guest_grants live JOIN groups g ON g.id = live.group_id
    JOIN seats s ON s.group_id = live.group_id AND s.id = live.seat_id
    WHERE live.device_id = devices.id AND live.revoked_at IS NULL AND live.link_epoch = g.link_epoch
      AND s.status = 'active' AND s.account_id IS NULL AND g.purging_at IS NULL)`,
  /**
   * Adds ?3 changes of ?4 stored bytes to a device's counts of day ?2, which start again at 0 on a new
   * day.
   */
  takeOps: `UPDATE devices SET ops_n = CASE WHEN ops_day = ?2 THEN ops_n ELSE 0 END + ?3,
  ops_bytes = CASE WHEN ops_day = ?2 THEN ops_bytes ELSE 0 END + ?4, ops_day = ?2
WHERE id = ?1`,
  /** The same for the rows a device read. */
  takeRows:
    'UPDATE devices SET rows_n = CASE WHEN rows_day = ?2 THEN rows_n ELSE 0 END + ?3, rows_day = ?2 WHERE id = ?1',
  /**
   * Takes one from a fixed window: ?1 bucket, ?2 its start, ?3 its expiry, ?4 the cap. The new count
   * comes back only when the call is allowed; past the cap nothing is written.
   */
  counterTake: `INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, ?2, 1, ?3)
ON CONFLICT (bucket, window_start) DO UPDATE SET n = n + 1 WHERE counters.n < ?4 RETURNING n`,
  /**
   * Marks that something is being watched until ?2: one row each for the buckets in the list ?1, from
   * window 0. One that is there already lasts until then instead.
   */
  startCounters: `INSERT INTO counters (bucket, window_start, n, expires_at)
SELECT value, 0, 1, ?2 FROM json_each(?1) WHERE true
ON CONFLICT (bucket, window_start) DO UPDATE SET expires_at = excluded.expires_at`,
  /**
   * What decides on a reset email, in one step for every address: how many of a day, which starts at ?3,
   * the counters ?1 and ?2 have used, and whether an account here has the address ?4, in capitals or not.
   */
  resetState: `SELECT coalesce((SELECT n FROM counters WHERE bucket = ?1 AND window_start = ?3), 0) AS known_used,
  coalesce((SELECT n FROM counters WHERE bucket = ?2 AND window_start = ?3), 0) AS other_used,
  EXISTS (SELECT 1 FROM accounts WHERE email = ?4 COLLATE NOCASE) AS is_known`,
  /** The place of a device in a group, also one that is over. */
  grantOf: `SELECT device_id, group_id, seat_id, link_epoch, notify, created_at, revoked_at
FROM guest_grants WHERE device_id = ?1 AND group_id = ?2`,
  /** A new device of a guest: ?1 id, ?2 hash of its secret, ?3 label, ?4 locale, ?5 now, ?6 its expiry. */
  insertDevice: `INSERT INTO devices (id, secret_hash, kind, label, locale, created_at, last_seen_at, expires_at)
VALUES (?1, ?2, 'guest', ?3, ?4, ?5, ?5, ?6)`,
  /**
   * Gives a device a place in a group: ?1 device, ?2 group, ?3 seat, ?4 link epoch, ?5 now. Back at the
   * name it had, it keeps its start date and settings, so nobody gets an older date by joining again;
   * any other name starts anew.
   */
  upsertGrant: `INSERT INTO guest_grants (device_id, group_id, seat_id, link_epoch, notify, created_at, revoked_at)
VALUES (?1, ?2, ?3, ?4, NULL, ?5, NULL)
ON CONFLICT (device_id, group_id) DO UPDATE SET
  created_at = CASE WHEN guest_grants.seat_id = excluded.seat_id THEN guest_grants.created_at ELSE excluded.created_at END,
  notify = CASE WHEN guest_grants.seat_id = excluded.seat_id THEN guest_grants.notify ELSE NULL END,
  seat_id = excluded.seat_id, link_epoch = excluded.link_epoch, revoked_at = NULL`,
  /** Several counters, [{b, w}]. */
  countersRead: `SELECT n.bucket, n.window_start, n.n, n.expires_at FROM json_each(?1) AS c
CROSS JOIN counters n ON n.bucket = c.value->>'b' AND n.window_start = c.value->>'w'`,
  /**
   * A bootstrap page: the current op of each entity after an id, in id order, tombstones included, at
   * most ?3 and about ?4 bytes. The op of an entity names it, so the next one is looked for from there.
   */
  bootstrapPage: `WITH RECURSIVE page AS (
  SELECT 0 AS before, o.* FROM ops o
  WHERE o.group_id = ?1 AND o.seq = (SELECT last_seq FROM entities WHERE group_id = ?1 AND id > ?2 ORDER BY id LIMIT 1)
  UNION ALL
  SELECT page.before + octet_length(page.state) + coalesce(octet_length(page.patch), 0)
    + coalesce(octet_length(page.delta), 0), n.*
  FROM page CROSS JOIN ops n ON n.group_id = ?1 AND n.seq = (
    SELECT e.last_seq FROM entities e WHERE e.group_id = ?1 AND e.id > page.entity_id ORDER BY e.id LIMIT 1)
  WHERE page.before + octet_length(page.state) + coalesce(octet_length(page.patch), 0)
    + coalesce(octet_length(page.delta), 0) <= ?4
  LIMIT ?3)
SELECT group_id, seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq,
  actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at, schema_v, redacted_at
FROM page`,
  /**
   * Whether a group has an entity after an id that was there at head ?3: what a bootstrap page that ends
   * there has left out. One that was made since is not the page's to bring.
   */
  entityAfter:
    'SELECT 1 AS left FROM entities WHERE group_id = ?1 AND id > ?2 AND created_seq <= ?3 LIMIT 1',
  /**
   * A group's latest ops, at most ?2 and about ?4 bytes, and as the last row its op at seq ?3, the
   * current one of its settings, which comes twice when it is one of the latest.
   */
  recentOps: `WITH RECURSIVE page AS (
  SELECT 0 AS before, o.* FROM ops o
  WHERE o.group_id = ?1 AND o.seq = (SELECT max(seq) FROM ops WHERE group_id = ?1)
  UNION ALL
  SELECT page.before + octet_length(page.state) + coalesce(octet_length(page.patch), 0)
    + coalesce(octet_length(page.delta), 0), n.*
  FROM page CROSS JOIN ops n ON n.group_id = ?1 AND n.seq = page.seq - 1
  WHERE page.before + octet_length(page.state) + coalesce(octet_length(page.patch), 0)
    + coalesce(octet_length(page.delta), 0) <= ?4
  LIMIT ?2)
SELECT group_id, seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq,
  actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at, schema_v, redacted_at
FROM page
UNION ALL
SELECT group_id, seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq,
  actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at,
  schema_v, redacted_at
FROM ops WHERE group_id = ?1 AND seq = ?3`,
  /**
   * The names of a group and what is known of its files, as phones keep them: t says which, j holds the
   * row as JSON. Where the bytes are and what a scan read stay here.
   */
  seatsAndFiles: `SELECT 'seat' AS t, json_object('id', id, 'name', name, 'hh', household, 'acct', account_id,
  'st', status, 'into', merged_into, 'rev', rev, 'last_seq', last_seq) AS j
FROM seats WHERE group_id = ?1
UNION ALL
SELECT 'file', json_object('id', id, 'status', status, 'purpose', purpose, 'entity_id', entity_id,
  'parts', parts, 'mime', mime, 'bytes', bytes, 'width', width, 'height', height, 'pages', pages,
  'scan_status', scan_status, 'created_by_seat', created_by_seat, 'created_by_device', created_by_device,
  'created_at', created_at, 'detached_at', detached_at, 'purged_at', purged_at)
FROM files WHERE owner_id = ?1`,
  /** A group's ops before a seq, newest first, at most ?3 and about ?4 bytes. */
  historyPage: `WITH RECURSIVE page AS (
  SELECT 0 AS before, o.* FROM ops o
  WHERE o.group_id = ?1 AND o.seq = (SELECT max(seq) FROM ops WHERE group_id = ?1 AND seq < ?2)
  UNION ALL
  SELECT page.before + octet_length(page.state) + coalesce(octet_length(page.patch), 0)
    + coalesce(octet_length(page.delta), 0), n.*
  FROM page CROSS JOIN ops n ON n.group_id = ?1 AND n.seq = page.seq - 1
  WHERE page.before + octet_length(page.state) + coalesce(octet_length(page.patch), 0)
    + coalesce(octet_length(page.delta), 0) <= ?4
  LIMIT ?3)
SELECT group_id, seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq,
  actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at, schema_v, redacted_at
FROM page`,
  /** An account's events after a seq, in order. */
  accountEvents:
    'SELECT seq, kind, payload, created_at FROM account_events WHERE account_id = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3',
  /** What an account's phones keep a copy of: t names the part, j holds the row as JSON. */
  accountSet: `SELECT 'profile' AS t, json_object('id', id, 'name', display_name, 'email', email, 'role', role,
  'currency', default_currency, 'locale', locale, 'time_zone', time_zone) AS j
FROM accounts WHERE id = ?1
UNION ALL
SELECT 'contact', json_object('id', id, 'name', name, 'linked_account_id', linked_account_id,
  'created_at', created_at, 'updated_at', updated_at)
FROM contacts WHERE account_id = ?1
UNION ALL
SELECT 'contact_seat', json_object('group_id', group_id, 'seat_id', seat_id, 'contact_id', contact_id,
  'created_at', created_at)
FROM contact_seats WHERE account_id = ?1
UNION ALL
SELECT 'block', json_object('blocked_id', blocked_id, 'created_at', created_at)
FROM blocks WHERE account_id = ?1
UNION ALL
SELECT 'invite', json_object('id', id, 'group_id', group_id, 'seat_id', seat_id, 'created_at', created_at,
  'expires_at', expires_at, 'used_at', used_at, 'revoked_at', revoked_at)
FROM invites WHERE created_by = ?1`,
  /**
   * Keeps a device signed in: ?2 now, ?3 the new expiry. It changes no row when the secret, whose hash
   * is ?4, was replaced or the device revoked since the session was read.
   */
  slide: `UPDATE devices SET last_seen_at = ?2, expires_at = ?3
WHERE id = ?1 AND secret_hash = ?4 AND revoked_at IS NULL`,
  /**
   * Picks the accounts whose alerts the next lease looks at: up to 100 that have one, due or not, from
   * behind the last of the lease before it and then around. So none is hidden, however many there are.
   * The list is a row of meta, which changes only when the accounts do.
   */
  alertWalk: `WITH RECURSIVE place (ref) AS MATERIALIZED (
  SELECT coalesce((SELECT value->>'$[#-1]' FROM meta WHERE key = 'alert_walk'), '')),
behind (ref) AS (
  SELECT min(b.ref_id) FROM jobs b WHERE b.kind = 'alert' AND b.ref_id > (SELECT ref FROM place)
  UNION ALL
  SELECT (SELECT min(j.ref_id) FROM jobs j WHERE j.kind = 'alert' AND j.ref_id > behind.ref) FROM behind
  WHERE behind.ref IS NOT NULL LIMIT 101),
around (ref) AS (
  SELECT min(a.ref_id) FROM jobs a WHERE a.kind = 'alert' AND a.ref_id <= (SELECT ref FROM place)
  UNION ALL
  SELECT (SELECT min(j.ref_id) FROM jobs j WHERE j.kind = 'alert' AND j.ref_id > around.ref
    AND j.ref_id <= (SELECT ref FROM place)) FROM around
  WHERE around.ref IS NOT NULL LIMIT 101)
INSERT INTO meta (key, value)
SELECT 'alert_walk', json_group_array(ref) FROM (
  SELECT ref FROM behind WHERE ref IS NOT NULL UNION ALL SELECT ref FROM around WHERE ref IS NOT NULL LIMIT 100)
WHERE true HAVING count(*) > 0
ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE meta.value <> excluded.value`,
  /**
   * Leases due jobs for 2 minutes at ?1: at most 7 light ones by priority and 1 heavy one. A lease
   * never touches attempts. The rows come back in no order, each with the locked_until that names its
   * lease.
   *
   * Up to 5 of the light ones are alerts, by turns: one due alert of an account, and first the account
   * that was not served for the longest time. So an account neither holds up others by having many alerts
   * nor falls behind by it. The accounts are those of alertWalk. Of an account the alert of the lowest rank
   * comes first: 0 when it tells of a write that ended the other sessions, and 2 for any other; a rank is
   * odd once nobody is left to reach but who was tried. Those come after the others, but for the one that
   * waits longest, so that accounts which nothing reaches hold up nobody. Within a rank the one that was
   * due first goes first, and an alert that goes on keeps that time while somebody is left who was not
   * tried: it is done before one that was made after it starts. Each rank is looked up by itself, since a
   * list of them costs three rows more for each account.
   *
   * Of the other light kinds the 100 oldest are looked at. Each part repeats the words of its index,
   * which SQLite only uses for a condition that is the same, so that a thousand heavy jobs that wait cost
   * a run nothing.
   */
  leaseJobs: `WITH waits AS MATERIALIZED (
  SELECT t.id, t.rank & 1 AS tried, max(t.due_at, coalesce(a.alerted_at, 0)) AS since
  FROM meta m CROSS JOIN json_each(m.value) AS c CROSS JOIN jobs t ON t.rowid = coalesce(
    (SELECT f.rowid FROM jobs f WHERE f.kind = 'alert' AND f.ref_id = c.value AND f.rank = 0 AND f.due_at <= ?1
      AND (f.locked_until IS NULL OR f.locked_until < ?1) ORDER BY f.due_at LIMIT 1),
    (SELECT f.rowid FROM jobs f WHERE f.kind = 'alert' AND f.ref_id = c.value AND f.rank = 1 AND f.due_at <= ?1
      AND (f.locked_until IS NULL OR f.locked_until < ?1) ORDER BY f.due_at LIMIT 1),
    (SELECT f.rowid FROM jobs f WHERE f.kind = 'alert' AND f.ref_id = c.value AND f.rank = 2 AND f.due_at <= ?1
      AND (f.locked_until IS NULL OR f.locked_until < ?1) ORDER BY f.due_at LIMIT 1),
    (SELECT f.rowid FROM jobs f WHERE f.kind = 'alert' AND f.ref_id = c.value AND f.rank = 3 AND f.due_at <= ?1
      AND (f.locked_until IS NULL OR f.locked_until < ?1) ORDER BY f.due_at LIMIT 1))
  LEFT JOIN accounts a ON a.id = c.value
  WHERE m.key = 'alert_walk'),
turns AS MATERIALIZED (
  SELECT id FROM waits ORDER BY id <> (SELECT id FROM waits ORDER BY since, id LIMIT 1), tried, since, id LIMIT 5),
others AS MATERIALIZED (
  SELECT id, kind, due_at FROM jobs WHERE due_at <= ?1 AND (locked_until IS NULL OR locked_until < ?1)
    AND kind NOT IN ('alert', 'purge_group', 'purge_account', 'bulk', 'filepurge')
  ORDER BY due_at LIMIT 100),
light AS MATERIALIZED (
  SELECT id FROM others ORDER BY CASE kind WHEN 'owner_alert' THEN 1 WHEN 'notify' THEN 2
    WHEN 'remind' THEN 3 WHEN 'recur' THEN 4 WHEN 'fx' THEN 5 ELSE 6 END, due_at
  LIMIT 7 - (SELECT count(*) FROM turns)),
heavy AS MATERIALIZED (
  SELECT id FROM jobs WHERE due_at <= ?1 AND (locked_until IS NULL OR locked_until < ?1)
    AND kind IN ('purge_group', 'purge_account', 'bulk', 'filepurge')
  ORDER BY due_at LIMIT 1)
UPDATE jobs SET locked_until = ?1 + 120000
WHERE id IN (SELECT id FROM turns UNION ALL SELECT id FROM light UNION ALL SELECT id FROM heavy)
RETURNING id, kind, due_at, group_id, ref_id, payload, attempts, locked_until, rank,
  CASE kind WHEN 'alert' THEN (SELECT a.alerted_at FROM accounts a WHERE a.id = jobs.ref_id) END AS turn_at`,
  /**
   * Gives back leases that a run did not start, [{id, l}] with l the lease's locked_until. A job that
   * another run leased since, or that a write put back, has another one and stays as it is.
   */
  releaseJobs: `UPDATE jobs SET locked_until = NULL
FROM json_each(?1) AS c WHERE jobs.id = c.value->>'id' AND jobs.locked_until = c.value->>'l'`,
  /** Deletes finished jobs, [{id, l}], under the same rule. */
  finishJobs: `DELETE FROM jobs WHERE (id, locked_until) IN (
  SELECT c.value->>'id', c.value->>'l' FROM json_each(?1) AS c)`,
  /** Refuses the writes of a run whose lease of job ?1 until ?2 is over, for whatever reason. */
  guardLease: `INSERT INTO batch_guard (ok) SELECT 0 WHERE NOT EXISTS (
  SELECT 1 FROM jobs WHERE id = ?1 AND locked_until = ?2)`,
  /**
   * Has job ?1, leased until ?2, run again at ?3 with payload ?4, from its first try. With ?5 = 1 its
   * rank says from then on that nobody is left but who was tried.
   */
  repeatJob: `UPDATE jobs SET locked_until = NULL, due_at = ?3, payload = ?4, attempts = 0, last_error = NULL,
  rank = rank | ?5
WHERE id = ?1 AND locked_until = ?2`,
  /** Has job ?1, leased until ?2, try again at ?3 after a failure with code ?4. */
  retryJob: `UPDATE jobs SET locked_until = NULL, due_at = ?3, attempts = attempts + 1, last_error = ?4
WHERE id = ?1 AND locked_until = ?2`,
  /** The rows written and read on day ?1, and whether heavy work waits because of them. */
  dayRows: `SELECT (SELECT value FROM usage_daily WHERE day = ?1 AND metric = 'd1_rows_written') AS written,
  (SELECT value FROM usage_daily WHERE day = ?1 AND metric = 'd1_rows_read') AS read,
  (SELECT value FROM meta WHERE key = 'write_budget_paused') AS paused`,
  /**
   * Leaves at the end of a run at ?1 what the health route shows, {at, since, open}: when that was, since
   * when the light job waits that waits longest, whether a run has it or not, and 1 when an alert to the
   * owner is open (';' is the character after ':'). It writes only when since or open changed, or when
   * the row is so old that it would pass 5 minutes before the next run.
   *
   * Heavy jobs are done one after the other, so one that waits for hours is no sign of a fault. Neither is
   * an alert that was tried, nor one of an account that has its turns: it waits since the last of them.
   * The accounts are those that this run looked at; a list that is left from when there were alerts is not
   * gone through. 9e15 stands for never.
   */
  noteRun: `INSERT INTO meta (key, value)
SELECT 'last_run', json_object('at', ?1, 'since', nullif(min(since), 9e15), 'open', EXISTS (
  SELECT 1 FROM jobs o WHERE o.id >= 'owner_alert:' AND o.id < 'owner_alert;'
    AND json_extract(o.payload, '$.s') IS NULL))
FROM (
  SELECT max(min(
      coalesce((SELECT min(f.due_at) FROM jobs f WHERE f.kind = 'alert' AND f.ref_id = c.value AND f.rank = 0
        AND f.due_at <= ?1), 9e15),
      coalesce((SELECT min(f.due_at) FROM jobs f WHERE f.kind = 'alert' AND f.ref_id = c.value AND f.rank = 2
        AND f.due_at <= ?1), 9e15)),
    coalesce((SELECT t.alerted_at FROM accounts t WHERE t.id = c.value), 0)) AS since
  FROM meta m CROSS JOIN json_each(m.value) AS c
  WHERE m.key = 'alert_walk' AND EXISTS (SELECT 1 FROM jobs e WHERE e.kind = 'alert' AND e.ref_id > '')
  UNION ALL
  SELECT coalesce((SELECT min(l.due_at) FROM jobs l WHERE l.due_at <= ?1
    AND l.kind NOT IN ('alert', 'purge_group', 'purge_account', 'bulk', 'filepurge')), 9e15))
WHERE true
ON CONFLICT (key) DO UPDATE SET value = excluded.value
WHERE meta.value->>'since' IS NOT excluded.value->>'since' OR meta.value->>'open' <> excluded.value->>'open'
  OR meta.value->>'at' <= ?1 - 270000`,
  /** Notes that some accounts had their turn: whoever waits since before ?2 goes before them. */
  alertTurns: 'UPDATE accounts SET alerted_at = ?2 WHERE id IN (SELECT value FROM json_each(?1))',
  /** The totals of some days. */
  usageOfDays:
    'SELECT day, metric, value FROM usage_daily WHERE day IN (SELECT value FROM json_each(?1))',
  /** Adds {metric: n} to the totals of day ?1. */
  usageUpsert: `INSERT INTO usage_daily (day, metric, value) SELECT ?1, c.key, c.value FROM json_each(?2) AS c WHERE true
ON CONFLICT (day, metric) DO UPDATE SET value = value + excluded.value`,
  /** Raises the totals of day ?1 to {metric: n}. None goes down: what D1 says of itself comes late. */
  usageSet: `INSERT INTO usage_daily (day, metric, value) SELECT ?1, c.key, c.value FROM json_each(?2) AS c WHERE true
ON CONFLICT (day, metric) DO UPDATE SET value = max(value, excluded.value)`,

  // Signing in and out.

  /**
   * Refuses a write that was planned on an older history of account ?1 than the one there is. An account
   * that does not exist yet passes.
   */
  guardEventSeq:
    'INSERT INTO batch_guard (ok) SELECT 0 FROM accounts WHERE id = ?1 AND event_seq <> ?2',
  /**
   * Refuses a write that was planned on a device whose secret was replaced since, that was signed out,
   * or whose session belongs to another epoch than ?3, which is null for a guest.
   */
  guardDevice: `INSERT INTO batch_guard (ok) SELECT 0 WHERE NOT EXISTS (
  SELECT 1 FROM devices WHERE id = ?1 AND secret_hash = ?2 AND revoked_at IS NULL AND session_epoch IS ?3)`,
  /**
   * Queues a security alert ?2 of account ?1 at ?5, unless no device but ?4 is signed in to it. It is due
   * a minute later for each alert of the account that waits already, 30 at most: the first one of anybody
   * goes before the many of somebody else. With ?6 above 0 the payload ?3 takes a copy of the push
   * subscriptions of the 10 devices that came to the account first and the 10 that came last, for a
   * write that then clears or changes them. With ?6 at 1 the same write ends the other sessions: the
   * alert is due at once and goes before every other of the account. At 2 it only takes the copy and
   * stands with the others, since whoever knows the password can make as many of those as they like.
   */
  queueAlert: `WITH live AS (
  SELECT count(*) AS n, json_group_array(s.rowid ORDER BY s.created_at, s.id) AS list
  FROM accounts o JOIN devices s ON s.account_id = o.id
  WHERE o.id = ?1 AND s.id <> ?4 AND s.kind = 'account' AND s.revoked_at IS NULL AND s.expires_at > ?5
    AND s.session_epoch = o.session_epoch AND s.push_endpoint IS NOT NULL)
INSERT INTO jobs (id, kind, due_at, ref_id, payload, rank, created_at)
SELECT ?2, 'alert', CASE WHEN ?6 = 1 THEN ?5 ELSE ?5 + 60000 * (SELECT count(*) FROM (
    SELECT 1 FROM jobs w WHERE w.id >= 'alert:' || ?1 || ':' AND w.id < 'alert:' || ?1 || ';' LIMIT 30)) END,
  ?1, CASE WHEN ?6 > 0 THEN json_set(?3, '$.subs', json((SELECT json_group_array(json_object(
      'endpoint', t.push_endpoint, 'keys', json_object('p256dh', t.push_p256dh, 'auth', t.push_auth)) ORDER BY c.key)
    FROM live CROSS JOIN json_each(live.list) AS c CROSS JOIN devices t ON t.rowid = c.value
    WHERE c.key < 10 OR c.key >= live.n - 10))) ELSE ?3 END, CASE WHEN ?6 = 1 THEN 0 ELSE 2 END, ?5
FROM accounts a
WHERE a.id = ?1 AND EXISTS (SELECT 1 FROM devices d
  WHERE d.account_id = ?1 AND d.id <> ?4 AND d.kind = 'account' AND d.revoked_at IS NULL AND d.expires_at > ?5
    AND d.session_epoch = a.session_epoch)
ON CONFLICT (id) DO NOTHING`,
  /** A new device of an account: ?1 {id, account, epoch, auth, label, locale, now, expires}, ?2 the hash. */
  insertAccountDevice: `INSERT INTO devices (id, secret_hash, kind, account_id, session_epoch, auth_at, label, locale,
  created_at, last_seen_at, expires_at)
VALUES (?1->>'id', ?2, 'account', ?1->>'account', ?1->>'epoch', ?1->>'auth', ?1->>'label', ?1->>'locale',
  ?1->>'now', ?1->>'now', ?1->>'expires')`,
  /**
   * The hash of the secret of device ?1 that a phone gets back when it did not hear of its last sign-in:
   * it still sends the secret whose hash is ?2, which that sign-in replaced at ?5 or later, and it has just
   * proven account ?3, of epoch ?4, again. Only a sign-in sets auth_at; a session that is used moves every
   * other time of the row.
   */
  deviceByOldSecret: `SELECT secret_hash FROM devices WHERE id = ?1 AND old_secret_hash = ?2 AND account_id = ?3
  AND kind = 'account' AND session_epoch = ?4 AND auth_at >= ?5 AND revoked_at IS NULL`,
  /**
   * Signs a device that is there in to an account, with a new secret; its grants and its counts stay. Its
   * push subscription stays only on a device of the same account: another may be of whoever used the
   * browser before. For the same reason a device that comes from elsewhere counts as made now: the alerts
   * of an account go by when its devices came to it, and a guest of long ago is none of the first. ?3 is the
   * hash it was planned on, so a device signed out or signed in anew since keeps what it has. ?4 is the
   * hash of the secret that the phone came with, for when the answer gets lost.
   */
  adoptDevice: `UPDATE devices SET kind = 'account', account_id = ?1->>'account', session_epoch = ?1->>'epoch',
  auth_at = ?1->>'auth', secret_hash = ?2, label = ?1->>'label', locale = ?1->>'locale',
  last_seen_at = ?1->>'now', expires_at = ?1->>'expires',
  push_endpoint = CASE WHEN kind = 'account' AND account_id = ?1->>'account' THEN push_endpoint END,
  push_p256dh = CASE WHEN kind = 'account' AND account_id = ?1->>'account' THEN push_p256dh END,
  push_auth = CASE WHEN kind = 'account' AND account_id = ?1->>'account' THEN push_auth END,
  created_at = CASE WHEN kind = 'account' AND account_id = ?1->>'account' THEN created_at ELSE ?1->>'now' END,
  old_secret_hash = ?4
WHERE id = ?1->>'id' AND secret_hash = ?3 AND revoked_at IS NULL`,
  /** Ends every session of account ?1 for a password last changed at ?2; that time never moves back. */
  bumpAccountEpoch: `UPDATE accounts SET session_epoch = session_epoch + 1,
  pw_updated_at = max(coalesce(pw_updated_at, ?2), ?2), updated_at = ?3 WHERE id = ?1`,
  /** Learns when the password of an account last changed, when it was not known. */
  fillPasswordTime:
    'UPDATE accounts SET pw_updated_at = ?2 WHERE id = ?1 AND pw_updated_at IS NULL',
  /** Drops the push subscriptions and the replaced secrets of an account's devices, all but device ?2. */
  clearOtherDevices: `UPDATE devices SET push_endpoint = NULL, push_p256dh = NULL, push_auth = NULL,
  old_secret_hash = NULL
WHERE account_id = ?1 AND id <> ?2 AND (push_endpoint IS NOT NULL OR old_secret_hash IS NOT NULL)`,
  /** The keys of a device's push subscription. */
  pushKeys: 'SELECT push_p256dh, push_auth FROM devices WHERE id = ?1',
  /**
   * Stores a push subscription of device ?1, while its secret has the hash ?2 and its session lives. A
   * guest's device needs a place that lives, as membership counts it, whose rule is repeated here and in
   * the others that membership names: with its last place what is stored goes, and without one nothing is
   * stored again.
   */
  storePush: `UPDATE devices SET push_endpoint = ?3, push_p256dh = ?4, push_auth = ?5, push_failures = 0,
  push_failed_at = NULL
WHERE id = ?1 AND secret_hash = ?2 AND revoked_at IS NULL AND CASE WHEN account_id IS NULL THEN EXISTS (
  SELECT 1 FROM guest_grants live JOIN groups g ON g.id = live.group_id
  JOIN seats s ON s.group_id = live.group_id AND s.id = live.seat_id
  WHERE live.device_id = devices.id AND live.revoked_at IS NULL AND live.link_epoch = g.link_epoch
    AND s.status = 'active' AND s.account_id IS NULL AND g.purging_at IS NULL)
ELSE EXISTS (
  SELECT 1 FROM accounts a
  WHERE a.id = devices.account_id AND a.status = 'active' AND a.session_epoch = devices.session_epoch) END`,
  /**
   * Takes the address ?2 from the other devices of the account of device ?1, which has just stored it: a
   * phone whose cookie was lost comes back as a new device, and must not be told everything twice.
   */
  clearSamePush: `UPDATE devices SET push_endpoint = NULL, push_p256dh = NULL, push_auth = NULL
WHERE account_id = (SELECT mine.account_id FROM devices mine WHERE mine.id = ?1 AND mine.push_endpoint = ?2)
  AND id <> ?1 AND push_endpoint = ?2`,
  /** Drops the push subscription of a device. */
  clearPush: `UPDATE devices SET push_endpoint = NULL, push_p256dh = NULL, push_auth = NULL
WHERE id = ?1 AND push_endpoint IS NOT NULL`,
  /**
   * Stores what came of sends at ?2: ?1 [{d, e, o}], the device, the address that was used and 'done',
   * 'failed' or 'dead'. A subscription that is over goes, and one that failed 5 times in a row. Of the
   * failures of an hour one counts, or a push service that is down for some minutes would lose them all.
   * One that the phone replaced since is left alone.
   */
  pushOutcomes: `UPDATE devices SET
  push_failures = CASE WHEN x.o = 'failed' AND devices.push_failures < 4 THEN devices.push_failures + 1 ELSE 0 END,
  push_failed_at = CASE WHEN x.o = 'failed' AND devices.push_failures < 4 THEN ?2 END,
  push_endpoint = CASE WHEN x.o = 'done' OR (x.o = 'failed' AND devices.push_failures < 4) THEN devices.push_endpoint END,
  push_p256dh = CASE WHEN x.o = 'done' OR (x.o = 'failed' AND devices.push_failures < 4) THEN devices.push_p256dh END,
  push_auth = CASE WHEN x.o = 'done' OR (x.o = 'failed' AND devices.push_failures < 4) THEN devices.push_auth END
FROM (SELECT value->>'d' AS d, value->>'e' AS e, value->>'o' AS o FROM json_each(?1)) x
WHERE devices.id = x.d AND devices.push_endpoint = x.e AND CASE x.o WHEN 'done' THEN devices.push_failures > 0
  WHEN 'failed' THEN coalesce(devices.push_failed_at, 0) <= ?2 - 3600000 ELSE true END`,
  /**
   * The devices of account ?1 that take messages at ?3, but for the one that did the account's event ?2:
   * the 10 that came first and the 10 that came last, or all when there are no more than 20. So nobody who
   * signs in again and again can push out the phones that were there before, nor keep out one that comes
   * after. A device that was signed out in any way is none of them. The list holds numbers of rows, since
   * it has no limit and a text has one.
   */
  pushTargets: `WITH live AS (
  SELECT count(*) AS n, json_group_array(d.rowid ORDER BY d.created_at, d.id) AS list
  FROM accounts a JOIN devices d ON d.account_id = a.id
  WHERE a.id = ?1 AND a.status = 'active' AND d.kind = 'account' AND d.revoked_at IS NULL AND d.expires_at > ?3
    AND d.session_epoch = a.session_epoch AND d.push_endpoint IS NOT NULL
    AND d.id IS NOT (SELECT e.device_id FROM account_events e WHERE e.account_id = ?1 AND e.seq = ?2))
SELECT t.id, t.push_endpoint AS endpoint, t.push_p256dh AS p256dh, t.push_auth AS auth, t.last_seen_at
FROM live CROSS JOIN json_each(live.list) AS c CROSS JOIN devices t ON t.rowid = c.value
WHERE c.key < 10 OR c.key >= live.n - 10
ORDER BY c.key`,
  /**
   * Those of the devices ?2 of account ?1 that still take messages at ?3, in the order of the list: whom an
   * alert that is under way has left, whoever signed in since.
   */
  pushTargetsLeft: `SELECT d.id, d.push_endpoint AS endpoint, d.push_p256dh AS p256dh, d.push_auth AS auth, d.last_seen_at
FROM accounts a CROSS JOIN json_each(?2) AS c CROSS JOIN devices d ON d.id = c.value
WHERE a.id = ?1 AND a.status = 'active' AND d.account_id = a.id AND d.kind = 'account' AND d.revoked_at IS NULL
  AND d.expires_at > ?3 AND d.session_epoch = a.session_epoch AND d.push_endpoint IS NOT NULL
ORDER BY c.key`,
  /** Signs a device out at ?2, while its secret is the one whose hash is ?3. */
  revokeDevice: `UPDATE devices SET revoked_at = ?2, push_endpoint = NULL, push_p256dh = NULL, push_auth = NULL,
  old_secret_hash = NULL
WHERE id = ?1 AND secret_hash = ?3 AND revoked_at IS NULL`,

  // Passkeys.

  /** A new passkey: ?1 {id, account, alg, count, transports, aaguid, backed_up, label, now}, ?2 its key. */
  insertPasskey: `INSERT INTO passkeys (credential_id, account_id, public_key, alg, sign_count, transports, aaguid,
  backed_up, label, created_at)
VALUES (?1->>'id', ?1->>'account', ?2, ?1->>'alg', ?1->>'count', ?1->>'transports', ?1->>'aaguid',
  ?1->>'backed_up', ?1->>'label', ?1->>'now')`,
  /** Notes that a passkey signed in and what its counter says now. */
  usePasskey: 'UPDATE passkeys SET sign_count = ?2, last_used_at = ?3 WHERE credential_id = ?1',
  /** Notes the challenge ?1 that a phone used, until ?2; a second time it fails. */
  useChallenge: 'INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, 0, 1, ?2)',

  // New accounts and recovery codes.

  /** Refuses a write that uses invite ?1 at ?2 unless it is still good. */
  guardInvite: `INSERT INTO batch_guard (ok) SELECT 0 WHERE NOT EXISTS (
  SELECT 1 FROM invites i JOIN accounts a ON a.id = i.created_by
  WHERE i.id = ?1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?2 AND a.status = 'active')`,
  /** Uses invite ?1 up for account ?2. */
  useInvite: 'UPDATE invites SET used_at = ?3, used_by = ?2 WHERE id = ?1',
  /** Refuses a new account whose id a group has, as guardNewGroups does the other way round. */
  guardNewAccount: 'INSERT INTO batch_guard (ok) SELECT 0 FROM groups WHERE id = ?1',
  /** A new account, {id, name, email, locale, role, invited_by, pw_updated_at, now}. */
  insertAccount: `INSERT INTO accounts (id, display_name, email, locale, role, invited_by, pw_updated_at, created_at,
  updated_at)
VALUES (?1->>'id', ?1->>'name', ?1->>'email', ?1->>'locale', ?1->>'role', ?1->>'invited_by',
  ?1->>'pw_updated_at', ?1->>'now', ?1->>'now')`,
  /** Lets a login of another service open an account. */
  insertAuthLink: `INSERT INTO auth_links (issuer, subject, account_id, created_at)
VALUES (?1, ?2, ?3, ?4)`,
  /** The ten recovery codes of account ?2: ?1 is their hashes, one after the other, 32 bytes each. */
  insertCodes: `INSERT INTO recovery_codes (code_hash, account_id, created_at)
SELECT substr(?1, 32 * value + 1, 32), ?2, ?3 FROM json_each('[0,1,2,3,4,5,6,7,8,9]')`,
  /** Refuses a write that uses a recovery code which was used or replaced since. */
  guardCode: `INSERT INTO batch_guard (ok) SELECT 0 WHERE NOT EXISTS (
  SELECT 1 FROM recovery_codes WHERE code_hash = ?1 AND used_at IS NULL)`,
  /** Uses a recovery code up. */
  useCode: 'UPDATE recovery_codes SET used_at = ?2 WHERE code_hash = ?1',
  /** A new meta row; it fails when the key exists. */
  metaPut: 'INSERT INTO meta (key, value) VALUES (?1, ?2)',
  /** A meta row, new or not. */
  metaSet:
    'INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  /** Removes a meta row. */
  metaDrop: 'DELETE FROM meta WHERE key = ?1',

  // Erasing a deleted group. Every step is guarded, so that none of it touches a group somebody restored.

  /**
   * Refuses to start erasing group ?1 unless it is at head ?2, as it was read, deleted, not started yet
   * and past the days it is kept at ?3.
   */
  guardPurgeStart: `INSERT INTO batch_guard (ok) SELECT 0 WHERE NOT EXISTS (
  SELECT 1 FROM groups WHERE id = ?1 AND head_seq = ?2 AND deleted_at IS NOT NULL
    AND purge_after <= ?3 AND purging_at IS NULL)`,
  /** Starts to erase a group. From here on nobody can read it, join it or bring it back. */
  startPurge: 'UPDATE groups SET purging_at = ?2 WHERE id = ?1',
  /** Refuses to erase anything of a group that was not marked for it. */
  guardPurging: `INSERT INTO batch_guard (ok) SELECT 0 WHERE NOT EXISTS (
  SELECT 1 FROM groups WHERE id = ?1 AND purging_at IS NOT NULL)`,
  /** Up to ?2 files of an owner that still have parts in a receipt database. */
  filesInSlots:
    'SELECT id, slot FROM files WHERE owner_id = ?1 AND slot IS NOT NULL ORDER BY id LIMIT ?2',
  /** Deletes some files of an owner, whose parts are gone. */
  dropFilesByIds:
    'DELETE FROM files WHERE owner_id = ?1 AND id IN (SELECT value FROM json_each(?2))',
  /** How much is left of a group, each table counted up to ?2 rows. */
  purgeLeft: `WITH some_grants AS (SELECT 1 FROM guest_grants WHERE group_id = ?1 LIMIT ?2),
some_entities AS (SELECT 1 FROM entities WHERE group_id = ?1 LIMIT ?2),
some_ops AS (SELECT 1 FROM ops WHERE group_id = ?1 LIMIT ?2),
some_seats AS (SELECT 1 FROM seats WHERE group_id = ?1 LIMIT ?2),
some_files AS (SELECT 1 FROM files WHERE owner_id = ?1 LIMIT ?2)
SELECT (SELECT count(*) FROM some_grants) AS guest_grants, (SELECT count(*) FROM some_entities) AS entities,
  (SELECT count(*) FROM some_ops) AS ops, (SELECT count(*) FROM some_seats) AS seats,
  (SELECT count(*) FROM some_files) AS files`,
  /** Each deletes the first ?2 rows of a group. A file that still has parts stays. */
  dropGrants: `DELETE FROM guest_grants WHERE group_id = ?1 AND device_id IN (
  SELECT device_id FROM guest_grants WHERE group_id = ?1 LIMIT ?2)`,
  dropEntities: `DELETE FROM entities WHERE group_id = ?1 AND id IN (
  SELECT id FROM entities WHERE group_id = ?1 ORDER BY id LIMIT ?2)`,
  dropOps: `DELETE FROM ops WHERE group_id = ?1 AND seq IN (
  SELECT seq FROM ops WHERE group_id = ?1 ORDER BY seq LIMIT ?2)`,
  dropSeats: `DELETE FROM seats WHERE group_id = ?1 AND id IN (
  SELECT id FROM seats WHERE group_id = ?1 ORDER BY id LIMIT ?2)`,
  dropFiles: `DELETE FROM files WHERE owner_id = ?1 AND slot IS NULL AND id IN (
  SELECT id FROM files WHERE owner_id = ?1 ORDER BY id LIMIT ?2)`,
  /**
   * What names group ?1 in a key or an index, up to 500 of each: the counters whose name starts with one
   * of ?2 and the id of the group, and the jobs about it but for ?3. ';' is the character after ':'.
   */
  groupMentions: `WITH c AS MATERIALIZED (
  SELECT counters.bucket, counters.window_start FROM json_each(?2) AS n CROSS JOIN counters
  WHERE counters.bucket >= n.value || ?1 AND counters.bucket < n.value || ?1 || ';' LIMIT 500),
j AS MATERIALIZED (SELECT id FROM jobs WHERE group_id = ?1 AND id <> ?3 LIMIT 500)
SELECT (SELECT count(*) FROM c) AS counters, (SELECT count(*) FROM j) AS jobs,
  (SELECT json_group_array(json_object('b', bucket, 'w', window_start)) FROM c) AS buckets,
  (SELECT json_group_array(id) FROM j) AS ids`,
  /** Deletes contact seats by their keys, [{a, g, s}]. */
  dropContactSeats: `DELETE FROM contact_seats WHERE (account_id, group_id, seat_id) IN (
  SELECT c.value->>'a', c.value->>'g', c.value->>'s' FROM json_each(?1) AS c)`,
  /** Deletes invites by id. */
  dropInvites: 'DELETE FROM invites WHERE id IN (SELECT value FROM json_each(?1))',
  /** Deletes counters by their keys, [{b, w}]. */
  dropCounters: `DELETE FROM counters WHERE (bucket, window_start) IN (
  SELECT c.value->>'b', c.value->>'w' FROM json_each(?1) AS c)`,
  /** Deletes the row of a group that is being erased; the last thing of it to go. */
  dropGroup: 'DELETE FROM groups WHERE id = ?1 AND purging_at IS NOT NULL',
  /** Forgets that the check of the balances was last at a group. */
  dropRefoldCursor: "DELETE FROM meta WHERE key = 'refold_cursor' AND value = ?1",

  // Sweeping what is old. The keys come from a page of the table; what changed since then stays.

  /** Takes the push subscriptions and the replaced secrets of the devices of a page that expired by ?2. */
  clearExpired: `UPDATE devices SET push_endpoint = NULL, push_p256dh = NULL, push_auth = NULL,
  old_secret_hash = NULL
WHERE id IN (SELECT value FROM json_each(?1)) AND expires_at <= ?2
  AND (push_endpoint IS NOT NULL OR old_secret_hash IS NOT NULL)`,
  /**
   * Deletes the devices of a page whose session ended before ?2, their grants with them. A new password
   * ends the sessions of an account without a word on their devices; they ended after they were last seen.
   */
  dropDevices: `DELETE FROM devices
WHERE id IN (SELECT value FROM json_each(?1)) AND (min(expires_at, coalesce(revoked_at, expires_at)) < ?2
  OR (last_seen_at < ?2 AND EXISTS (SELECT 1 FROM accounts a
    WHERE a.id = devices.account_id AND a.session_epoch <> devices.session_epoch)))`,
  /** Deletes events of accounts by their keys, [{a, s}]. */
  dropEvents: `DELETE FROM account_events WHERE (account_id, seq) IN (
  SELECT c.value->>'a', c.value->>'s' FROM json_each(?1) AS c)`,
  /**
   * Deletes up to ?2 counts of the days before ?1, the oldest first. The day stands outside the list as
   * well: without it, D1 on Cloudflare reads the whole table, though local D1 goes by the key.
   */
  dropUsage: `DELETE FROM usage_daily WHERE day < ?1 AND (day, metric) IN (
  SELECT day, metric FROM usage_daily WHERE day < ?1 ORDER BY day, metric LIMIT ?2)`,

  // Looking whether the balances of a group are what its log says.

  /**
   * What the live entities of a page of group ?1 after id ?2 are worth together, by currency and seat.
   * The sums are text: a number of JavaScript may not hold them.
   */
  effectSums: `WITH page AS MATERIALIZED (
  SELECT deleted, effect FROM entities WHERE group_id = ?1 AND id > ?2 ORDER BY id LIMIT 1000)
SELECT cur.key AS cur, seat.key AS seat, CAST(sum(seat.value) AS TEXT) AS n
FROM page CROSS JOIN json_each(page.effect) AS cur CROSS JOIN json_each(cur.value) AS seat
WHERE page.deleted = 0 GROUP BY 1, 2`,
  /** The size of that page, its last id, and how many of it are or were worth something. */
  effectPage: `WITH page AS MATERIALIZED (
  SELECT id, effect FROM entities WHERE group_id = ?1 AND id > ?2 ORDER BY id LIMIT 1000)
SELECT count(*) AS n, max(id) AS last, count(effect) AS worth FROM page`,
  /** Four entities of a group that are or were worth something, after the first ?2, with their states. */
  sampleEntities: `SELECT e.id, e.kind, e.rev, e.last_seq, e.deleted, e.effect, o.state
FROM entities e LEFT JOIN ops o ON o.group_id = e.group_id AND o.seq = e.last_seq
WHERE e.group_id = ?1 AND e.effect IS NOT NULL ORDER BY e.id LIMIT 4 OFFSET ?2`,
  /** The changes of some entities of group ?1, [{e, s}], each from seq s back to its first; 1,000 at most. */
  chainDeltas: `WITH RECURSIVE chain (e, seq) AS (
  SELECT c.value->>'e', c.value->>'s' FROM json_each(?2) AS c
  UNION ALL
  SELECT chain.e, o.prev_seq FROM chain CROSS JOIN ops o ON o.group_id = ?1 AND o.seq = chain.seq
  WHERE o.prev_seq IS NOT NULL
  LIMIT 1000)
SELECT chain.e, o.rev, o.delta FROM chain CROSS JOIN ops o ON o.group_id = ?1 AND o.seq = chain.seq`,
} as const;

/**
 * The reads that go through a whole table, for the jobs only: no request may run one. Each takes a page
 * in the order of the primary key, after a key ?1 that is a JSON array. Most give last, the key to go on
 * after or null when the table ends there, found, how many rows of the page match, and hits, a JSON list
 * of the keys of those.
 */
export const SWEEP_STATEMENTS = {
  /** The contact seats that name group ?2. */
  contactSeatsNaming: `WITH page AS MATERIALIZED (
  SELECT account_id, group_id, seat_id FROM contact_seats
  WHERE (account_id, group_id, seat_id) > (?1->>0, ?1->>1, ?1->>2)
  ORDER BY account_id, group_id, seat_id LIMIT 1000)
SELECT (SELECT json_array(account_id, group_id, seat_id) FROM page LIMIT 1 OFFSET 999) AS last,
  count(*) AS found, json_group_array(json_object('a', account_id, 'g', group_id, 's', seat_id)) AS hits
FROM page WHERE group_id = ?2`,
  /** The invites that name group ?2. */
  invitesNaming: `WITH page AS MATERIALIZED (
  SELECT id, group_id FROM invites WHERE id > ?1->>0 ORDER BY id LIMIT 1000)
SELECT (SELECT json_array(id) FROM page LIMIT 1 OFFSET 999) AS last,
  count(*) AS found, json_group_array(id) AS hits
FROM page WHERE group_id = ?2`,
  /** The counters whose window was over at ?2. */
  oldCounters: `WITH page AS MATERIALIZED (
  SELECT bucket, window_start, expires_at FROM counters WHERE (bucket, window_start) > (?1->>0, ?1->>1)
  ORDER BY bucket, window_start LIMIT 1000)
SELECT (SELECT json_array(bucket, window_start) FROM page LIMIT 1 OFFSET 999) AS last,
  count(*) AS found, json_group_array(json_object('b', bucket, 'w', window_start)) AS hits
FROM page WHERE expires_at <= ?2`,
  /** The devices that expired by ?2, were revoked or have a session of an old epoch, 200 rows a page. */
  oldDevices: `WITH page AS MATERIALIZED (
  SELECT d.id, d.expires_at, d.revoked_at, a.session_epoch <> d.session_epoch AS stale
  FROM devices d LEFT JOIN accounts a ON a.id = d.account_id WHERE d.id > ?1->>0 ORDER BY d.id LIMIT 200)
SELECT (SELECT json_array(id) FROM page LIMIT 1 OFFSET 199) AS last,
  count(*) AS found, json_group_array(id) AS hits
FROM page WHERE expires_at <= ?2 OR revoked_at IS NOT NULL OR stale = 1`,
  /** The invites that were used, revoked or over before ?2. */
  oldInvites: `WITH page AS MATERIALIZED (
  SELECT id, expires_at, used_at, revoked_at FROM invites WHERE id > ?1->>0 ORDER BY id LIMIT 1000)
SELECT (SELECT json_array(id) FROM page LIMIT 1 OFFSET 999) AS last,
  count(*) AS found, json_group_array(id) AS hits
FROM page WHERE min(expires_at, coalesce(used_at, expires_at), coalesce(revoked_at, expires_at)) < ?2`,
  /** Up to 1,000 events older than ?2 of a page of 200 accounts. */
  oldEvents: `WITH page AS MATERIALIZED (SELECT id FROM accounts WHERE id > ?1->>0 ORDER BY id LIMIT 200),
old AS MATERIALIZED (
  SELECT ev.account_id, ev.seq FROM page CROSS JOIN account_events ev ON ev.account_id = page.id
  WHERE ev.created_at < ?2 LIMIT 1000)
SELECT (SELECT json_array(id) FROM page LIMIT 1 OFFSET 199) AS last,
  count(*) AS found, json_group_array(json_object('a', account_id, 's', seq)) AS hits
FROM old`,
  /**
   * The groups of a page of 200 that should be erased at ?2 and have no job for it; the hits are the
   * rows of the jobs they need.
   */
  lostPurges: `WITH page AS MATERIALIZED (
  SELECT id, purge_after, purging_at FROM groups WHERE id > ?1->>0 ORDER BY id LIMIT 200)
SELECT (SELECT json_array(id) FROM page LIMIT 1 OFFSET 199) AS last,
  count(*) AS found, json_group_array(json_object('id', 'purge_group:' || page.id, 'kind', 'purge_group',
    'due_at', ?2, 'group_id', page.id, 'ref_id', NULL, 'payload', NULL, 'created_at', ?2)) AS hits
FROM page WHERE (page.purging_at IS NOT NULL OR page.purge_after <= ?2)
  AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = 'purge_group:' || page.id)`,
  /** The key a page of 200 groups ends with; nothing when it is the last page. */
  groupsPageEnd: 'SELECT id FROM groups WHERE id > ?1 ORDER BY id LIMIT 1 OFFSET 199',
  /**
   * The first ?4 groups, 50 at most, after ?1 and up to ?2 that nobody used since ?3: no account has a name there,
   * nothing changed, and no phone with a live grant was seen: live is what membership counts, whose rule
   * is repeated here and in the others that membership names.
   */
  dormantGroups: `SELECT g.id, g.name, g.head_seq, g.rev, g.last_seq, g.balances, g.link_secret, g.link_epoch,
  g.join_epoch, g.last_activity_at, o.state
FROM groups g JOIN ops o ON o.group_id = g.id AND o.seq = g.last_seq
WHERE g.id > ?1 AND g.id <= ?2 AND g.kind <> 'personal' AND g.deleted_at IS NULL
  AND g.purging_at IS NULL AND g.bulk_job IS NULL AND g.last_activity_at < ?3
  AND NOT EXISTS (SELECT 1 FROM seats s
    WHERE s.group_id = g.id AND s.status = 'active' AND s.account_id IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM guest_grants gg
    JOIN seats own ON own.group_id = gg.group_id AND own.id = gg.seat_id
    JOIN devices d ON d.id = gg.device_id
    WHERE gg.group_id = g.id AND gg.revoked_at IS NULL AND gg.link_epoch = g.link_epoch
      AND own.status = 'active' AND own.account_id IS NULL AND d.last_seen_at >= ?3)
ORDER BY g.id LIMIT min(50, ?4)`,
  /** The first group after ?1 that is not being erased. */
  nextGroup: 'SELECT id FROM groups WHERE id > ?1 AND purging_at IS NULL ORDER BY id LIMIT 1',
} as const;

/** The name of a statement of the sweeps. */
export type SweepStatement = keyof typeof SWEEP_STATEMENTS;

/** What most statements of the sweeps give. */
export type SweepPage = { last: string | null; found: number; hits: string };

/** A row of dormantGroups: a group to put away, and the state of its settings. */
export type DormantRow = Pick<
  GroupRow,
  | 'id'
  | 'name'
  | 'head_seq'
  | 'rev'
  | 'last_seq'
  | 'balances'
  | 'link_secret'
  | 'link_epoch'
  | 'join_epoch'
  | 'last_activity_at'
> &
  Pick<OpRow, 'state'>;

/** A hot statement's name. */
export type HotStatement = keyof typeof HOT_STATEMENTS;

/** A row of sessionRead: a device and, when it has an account, what the session check needs of it. */
export type SessionRow = Pick<
  DeviceRow,
  | 'id'
  | 'secret_hash'
  | 'kind'
  | 'account_id'
  | 'session_epoch'
  | 'auth_at'
  | 'label'
  | 'locale'
  | 'last_seen_at'
  | 'expires_at'
  | 'revoked_at'
  | 'push_endpoint'
  | 'ops_day'
  | 'ops_n'
  | 'ops_bytes'
  | 'rows_day'
  | 'rows_n'
> & {
  status: AccountRow['status'] | null;
  role: AccountRow['role'] | null;
  display_name: AccountRow['display_name'] | null;
  account_epoch: AccountRow['session_epoch'] | null;
  account_rev: AccountRow['rev'] | null;
  event_seq: AccountRow['event_seq'] | null;
};

/** The account behind a sign-in, as every statement that finds one reads it. */
export type SignInRow = Pick<
  AccountRow,
  'display_name' | 'role' | 'status' | 'session_epoch' | 'event_seq'
> & { account_id: AccountRow['id'] };

/** A row of authLink. */
export type AuthLinkAccountRow = SignInRow & Pick<AccountRow, 'pw_updated_at'>;

/** The row of resetState. */
export type ResetStateRow = { known_used: number; other_used: number; is_known: 0 | 1 };

/** A row of codeByHash. */
export type CodeAccountRow = SignInRow & Pick<RecoveryCodeRow, 'used_at'>;

/** A row of inviteById. */
export type InviteCheckRow = Pick<
  InviteRow,
  'secret_hash' | 'created_by' | 'group_id' | 'seat_id' | 'expires_at' | 'used_at' | 'revoked_at'
> & {
  creator_status: AccountRow['status'];
  group_name: GroupRow['name'] | null;
  seat_name: SeatRow['name'] | null;
};

/** A row of passkeyById. */
export type PasskeyAccountRow = SignInRow &
  Pick<PasskeyRow, 'public_key' | 'sign_count' | 'created_at'>;

/** A row of membership and membershipOne: a group, the caller's seat in it, and how it got there. */
export type MembershipRowDb = Pick<
  GroupRow,
  | 'id'
  | 'kind'
  | 'name'
  | 'head_seq'
  | 'rev'
  | 'last_seq'
  | 'balances'
  | 'link_secret'
  | 'link_epoch'
  | 'join_epoch'
  | 'epoch'
  | 'deleted_at'
  | 'purge_after'
  | 'quota_day'
  | 'quota_base_seq'
  | 'quota_bytes'
  | 'quota_guest_resets'
  | 'quota_account_resets'
  | 'quota_guest_deletes'
  | 'quota_account_deletes'
  | 'bulk_job'
> & { seat_id: SeatRow['id']; via: 'account' | 'guest' };

/** A row of groupHead: a group as whoever holds its link finds it. */
export type GroupLinkRow = Omit<MembershipRowDb, 'seat_id' | 'via'> &
  Pick<GroupRow, 'purging_at' | 'receipt_bytes'>;

/** A row of goneReasons; a part that does not exist is null. */
export type GoneRow = {
  group_id: GroupRow['id'];
  purging_at: GroupRow['purging_at'];
  /** The group's link epoch; null when there is no such group. */
  link_epoch: GroupRow['link_epoch'] | null;
  /** This device's grant and its seat. */
  seat_id: GuestGrantRow['seat_id'] | null;
  grant_epoch: GuestGrantRow['link_epoch'] | null;
  revoked_at: GuestGrantRow['revoked_at'];
  seat_status: SeatRow['status'] | null;
  seat_account: SeatRow['account_id'];
  /** The status of a seat the account holds there. */
  own_status: SeatRow['status'] | null;
};

/** A row of writeEntities: an entity head, all of its current op, and the op id that created it. */
export type WriteEntityRow = Pick<
  EntityRow,
  | 'group_id'
  | 'id'
  | 'kind'
  | 'rev'
  | 'last_seq'
  | 'last_op_id'
  | 'created_seq'
  | 'deleted'
  | 'effect'
  | 'file_ids'
  | 'parent_id'
> &
  Pick<
    OpRow,
    | 'state'
    | 'patch'
    | 'delta'
    | 'prev_seq'
    | 'undoes_seq'
    | 'actor_seat_id'
    | 'actor_kind'
    | 'device_id'
    | 'client_at'
    | 'created_at'
    | 'schema_v'
    | 'redacted_at'
    | 'bundle_id'
  > & {
    op_kind: OpRow['kind'];
    created_op_id: OpRow['op_id'];
  };
