/**
 * The ledger's hot statements (spec 7.1, 10, 12.4): the reads and counter writes every sync,
 * bootstrap, sign-in and dispatcher run makes. Each binds numbered parameters, a set of ids as one
 * JSON array read through json_each, so neither the statement count nor the parameter count grows
 * with groups, people or items (T4). Plan 1d's Worker runs them; the EXPLAIN QUERY PLAN test proves
 * each reaches its rows through a key or one of the six indexes, never a scan of a table.
 */
export const HOT_STATEMENTS = {
  /** A group's head for the write guard and the sync response. */
  groupHead:
    'SELECT id, kind, name, head_seq, rev, last_seq, balances, link_secret, link_epoch, epoch, deleted_at, purging_at, bulk_job, receipt_bytes FROM groups WHERE id = ?1',
  /** The heads of the groups a sync names. */
  groupsByIds:
    'SELECT id, head_seq, rev, deleted_at, purging_at FROM groups WHERE id IN (SELECT value FROM json_each(?1))',
  /** A group's seats, for membership and the removal guard. */
  seatsOfGroup:
    'SELECT id, name, account_id, household, status, merged_into, rev, last_seq FROM seats WHERE group_id = ?1',
  /** An account's seats across groups, through the partial index seats_account. */
  seatsOfAccount: 'SELECT group_id, id, status FROM seats WHERE account_id = ?1',
  /** A pull page: a group's ops after a seq, in order. */
  opsAfter:
    'SELECT seq, op_id, bundle_id, kind, entity_kind, entity_id, rev, prev_seq, undoes_seq, actor_seat_id, actor_kind, device_id, state, patch, delta, client_at, created_at, schema_v, redacted_at FROM ops WHERE group_id = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3',
  /** The ops at given seqs of one group, for undo and redaction. */
  opsBySeqs:
    'SELECT seq, kind, entity_kind, entity_id, rev, prev_seq, state FROM ops WHERE group_id = ?1 AND seq IN (SELECT value FROM json_each(?2))',
  /** One bill's edit history: its prev_seq chain, one row per version (spec 7.10). */
  editHistory:
    'WITH RECURSIVE chain (seq) AS (SELECT ?2 UNION ALL SELECT ops.prev_seq FROM ops JOIN chain ON ops.group_id = ?1 AND ops.seq = chain.seq WHERE ops.prev_seq IS NOT NULL) SELECT ops.seq, ops.kind, ops.state, ops.created_at FROM chain JOIN ops ON ops.group_id = ?1 AND ops.seq = chain.seq',
  /** The heads of the entities a write touches. */
  entitiesByIds:
    'SELECT id, kind, rev, last_seq, last_op_id, deleted, effect, file_ids FROM entities WHERE group_id = ?1 AND id IN (SELECT value FROM json_each(?2))',
  /** A bootstrap page of entity heads, in id order. */
  entitiesPage:
    'SELECT id, kind, rev, last_seq, deleted, effect, file_ids, parent_id FROM entities WHERE group_id = ?1 AND id > ?2 ORDER BY id LIMIT ?3',
  /** The files a bill names. */
  filesByIds:
    'SELECT id, status, entity_id, slot, parts, mime, bytes, detached_at FROM files WHERE owner_id = ?1 AND id IN (SELECT value FROM json_each(?2))',
  /** A device by its cookie's id. */
  deviceById:
    'SELECT id, secret_hash, kind, account_id, session_epoch, auth_at, revoked_at, expires_at, ops_day, ops_n, rows_day, rows_n FROM devices WHERE id = ?1',
  /** An account's devices, through the partial index devices_account. */
  devicesOfAccount:
    'SELECT id, kind, label, last_seen_at, revoked_at FROM devices WHERE account_id = ?1',
  /** A guest device's grants. */
  grantsOfDevice:
    'SELECT group_id, seat_id, link_epoch, revoked_at FROM guest_grants WHERE device_id = ?1',
  /** A group's guest grants, through guest_grants_group. */
  grantsOfGroup:
    'SELECT device_id, seat_id, link_epoch, revoked_at FROM guest_grants WHERE group_id = ?1',
  /** An account by id. */
  accountById:
    'SELECT id, display_name, email, role, status, session_epoch, rev, event_seq FROM accounts WHERE id = ?1',
  /** The account a sign-in names. */
  authLink: 'SELECT account_id FROM auth_links WHERE issuer = ?1 AND subject = ?2',
  /** A passkey by credential id. */
  passkeyById:
    'SELECT account_id, public_key, alg, sign_count FROM passkeys WHERE credential_id = ?1',
  /** An account's passkeys, through passkeys_account. */
  passkeysOfAccount:
    'SELECT credential_id, label, backed_up, last_used_at FROM passkeys WHERE account_id = ?1',
  /** A recovery code by its hash, naming no account. */
  recoveryCode: 'SELECT account_id, used_at FROM recovery_codes WHERE code_hash = ?1',
  /** An account's invites, through invites_creator. */
  invitesOfCreator:
    'SELECT id, group_id, seat_id, expires_at, used_at, revoked_at FROM invites WHERE created_by = ?1',
  /** The dispatcher's due jobs, through jobs_due. */
  dueJobs:
    'SELECT id, kind, group_id, ref_id, payload, attempts, locked_until FROM jobs WHERE due_at <= ?1 ORDER BY due_at LIMIT ?2',
  /** A fixed-window counter: one upsert, the new count returned. */
  counterBump:
    'INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, ?2, 1, ?3) ON CONFLICT (bucket, window_start) DO UPDATE SET n = n + 1 RETURNING n',
  /** The meta facts the Worker checks at start. */
  metaRead: 'SELECT key, value FROM meta WHERE key IN (SELECT value FROM json_each(?1))',
} as const;

/** A hot statement's name. */
export type HotStatement = keyof typeof HOT_STATEMENTS;
