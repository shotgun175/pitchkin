-- Migration 0001: the whole ledger schema of spec 7.3, one logical change (create the ledger).
-- Every statement is guarded (IF NOT EXISTS, or an upsert), so a run that stopped part way can be
-- applied again, whether or not D1 applies a file all or nothing.

CREATE TABLE IF NOT EXISTS meta (
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (key)
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT NULL,
  avatar_file_id TEXT NULL,
  default_currency TEXT NOT NULL DEFAULT 'USD',
  locale TEXT NOT NULL DEFAULT 'en',
  time_zone TEXT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  status TEXT NOT NULL DEFAULT 'active',
  merged_into TEXT NULL,
  invited_by TEXT NULL,
  session_epoch INTEGER NOT NULL DEFAULT 1,
  notify TEXT NOT NULL DEFAULT '{}',
  event_seq INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 1,
  pw_updated_at INTEGER NULL,
  alerted_at INTEGER NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS accounts_email ON accounts (email COLLATE NOCASE) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS auth_links (
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (issuer, subject)
);

CREATE TABLE IF NOT EXISTS passkeys (
  credential_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  alg INTEGER NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports TEXT NULL,
  aaguid TEXT NULL,
  backed_up INTEGER NOT NULL DEFAULT 0,
  label TEXT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NULL,
  PRIMARY KEY (credential_id)
);

CREATE INDEX IF NOT EXISTS passkeys_account ON passkeys (account_id);

CREATE TABLE IF NOT EXISTS recovery_codes (
  code_hash BLOB NOT NULL,
  account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  used_at INTEGER NULL,
  PRIMARY KEY (code_hash)
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT NOT NULL,
  secret_hash BLOB NOT NULL,
  kind TEXT NOT NULL,
  account_id TEXT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  session_epoch INTEGER NULL,
  auth_at INTEGER NULL,
  label TEXT NULL,
  locale TEXT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER NULL,
  push_endpoint TEXT NULL,
  push_p256dh TEXT NULL,
  push_auth TEXT NULL,
  push_failures INTEGER NOT NULL DEFAULT 0,
  push_failed_at INTEGER NULL,
  ops_day TEXT NULL,
  ops_n INTEGER NOT NULL DEFAULT 0,
  ops_bytes INTEGER NOT NULL DEFAULT 0,
  rows_day TEXT NULL,
  rows_n INTEGER NOT NULL DEFAULT 0,
  old_secret_hash BLOB NULL,
  PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS devices_account ON devices (account_id) WHERE account_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS groups (
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  head_seq INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 1,
  last_seq INTEGER NOT NULL DEFAULT 0,
  balances TEXT NOT NULL DEFAULT '{}',
  link_secret TEXT NULL,
  link_epoch INTEGER NOT NULL DEFAULT 1,
  join_epoch INTEGER NOT NULL DEFAULT 0,
  epoch INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NULL,
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  quota_day TEXT NULL,
  quota_base_seq INTEGER NULL,
  quota_bytes INTEGER NOT NULL DEFAULT 0,
  quota_guest_resets INTEGER NOT NULL DEFAULT 0,
  quota_account_resets INTEGER NOT NULL DEFAULT 0,
  quota_guest_deletes INTEGER NOT NULL DEFAULT 0,
  quota_account_deletes INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER NULL,
  purge_after INTEGER NULL,
  purging_at INTEGER NULL,
  bulk_job TEXT NULL,
  receipt_bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS guest_grants (
  device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES groups (id),
  seat_id TEXT NOT NULL,
  link_epoch INTEGER NOT NULL,
  notify TEXT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER NULL,
  PRIMARY KEY (device_id, group_id)
);

CREATE INDEX IF NOT EXISTS guest_grants_group ON guest_grants (group_id, link_epoch);

CREATE TABLE IF NOT EXISTS invites (
  id TEXT NOT NULL,
  secret_hash BLOB NOT NULL,
  created_by TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  group_id TEXT NULL,
  seat_id TEXT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER NULL,
  used_by TEXT NULL,
  revoked_at INTEGER NULL,
  PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS invites_creator ON invites (created_by);

CREATE TABLE IF NOT EXISTS blocks (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, blocked_id)
);

CREATE TABLE IF NOT EXISTS contacts (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  linked_account_id TEXT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, id)
);

CREATE TABLE IF NOT EXISTS contact_seats (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  group_id TEXT NOT NULL,
  seat_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, group_id, seat_id)
);

CREATE TABLE IF NOT EXISTS account_events (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  device_id TEXT NULL,
  payload TEXT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, seq)
);

CREATE TABLE IF NOT EXISTS seats (
  group_id TEXT NOT NULL REFERENCES groups (id),
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  account_id TEXT NULL REFERENCES accounts (id) ON DELETE SET NULL,
  household TEXT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  merged_into TEXT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  last_seq INTEGER NOT NULL,
  created_seq INTEGER NOT NULL,
  created_op_id TEXT NOT NULL,
  claimed_at INTEGER NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, id)
);

CREATE INDEX IF NOT EXISTS seats_account ON seats (account_id, group_id) WHERE account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS seats_active ON seats (group_id, account_id, id, name) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS ops (
  group_id TEXT NOT NULL REFERENCES groups (id),
  seq INTEGER NOT NULL,
  op_id TEXT NOT NULL,
  bundle_id TEXT NULL,
  kind TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  prev_seq INTEGER NULL,
  undoes_seq INTEGER NULL,
  actor_seat_id TEXT NULL,
  actor_kind TEXT NOT NULL,
  device_id TEXT NULL,
  state TEXT NOT NULL,
  patch TEXT NULL,
  delta TEXT NULL,
  client_at INTEGER NULL,
  created_at INTEGER NOT NULL,
  schema_v INTEGER NOT NULL DEFAULT 1,
  redacted_at INTEGER NULL,
  PRIMARY KEY (group_id, seq)
);

CREATE TABLE IF NOT EXISTS entities (
  group_id TEXT NOT NULL REFERENCES groups (id),
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  rev INTEGER NOT NULL,
  last_seq INTEGER NOT NULL,
  last_op_id TEXT NOT NULL,
  created_seq INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  effect TEXT NULL,
  file_ids TEXT NULL,
  parent_id TEXT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, id)
);

CREATE TABLE IF NOT EXISTS files (
  owner_id TEXT NOT NULL,
  id TEXT NOT NULL,
  status TEXT NOT NULL,
  purged_at INTEGER NULL,
  purpose TEXT NULL,
  entity_id TEXT NULL,
  slot INTEGER NULL,
  parts INTEGER NULL,
  mime TEXT NULL,
  bytes INTEGER NULL,
  sha256 BLOB NULL,
  width INTEGER NULL,
  height INTEGER NULL,
  pages INTEGER NULL,
  scan_status TEXT NULL,
  scan TEXT NULL,
  scan_model TEXT NULL,
  created_by_seat TEXT NULL,
  created_by_device TEXT NULL,
  created_at INTEGER NULL,
  detached_at INTEGER NULL,
  PRIMARY KEY (owner_id, id)
);

CREATE TABLE IF NOT EXISTS receipt_slots (
  slot INTEGER NOT NULL PRIMARY KEY,
  binding TEXT NOT NULL,
  status TEXT NOT NULL,
  bytes_used INTEGER NOT NULL DEFAULT 0,
  file_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  group_id TEXT NULL,
  ref_id TEXT NULL,
  payload TEXT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NULL,
  last_error TEXT NULL,
  rank INTEGER NOT NULL DEFAULT 2,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS jobs_group ON jobs (group_id) WHERE group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS jobs_heavy ON jobs (due_at) WHERE kind IN ('purge_group', 'purge_account', 'bulk', 'filepurge');
CREATE INDEX IF NOT EXISTS jobs_alert ON jobs (ref_id, rank, due_at) WHERE kind = 'alert';
CREATE INDEX IF NOT EXISTS jobs_light ON jobs (due_at) WHERE kind NOT IN ('alert', 'purge_group', 'purge_account', 'bulk', 'filepurge');

CREATE TABLE IF NOT EXISTS fx_rates (
  day TEXT NOT NULL,
  base TEXT NOT NULL,
  rates TEXT NOT NULL,
  source TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (day)
);

CREATE TABLE IF NOT EXISTS counters (
  bucket TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  n INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (bucket, window_start)
);

CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  value INTEGER NOT NULL,
  PRIMARY KEY (day, metric)
);

CREATE TABLE IF NOT EXISTS batch_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);

INSERT INTO meta (key, value) VALUES ('schema_version', '1')
  ON CONFLICT (key) DO UPDATE SET value = excluded.value;
