import type { HotStatement } from '../src/statements';

/**
 * The SEARCH line each hot statement's plan must contain (spec 12.4), read from SQLite 3.51's
 * EXPLAIN QUERY PLAN on migration 0001. A key search through an automatic index is
 * sqlite_autoindex_<table>_1; the six named indexes are spec 7.1's. The counter upsert inserts by
 * its key and has no SEARCH line.
 */
export const ACCESS_PATHS: Readonly<Record<HotStatement, readonly string[]>> = {
  groupHead: ['SEARCH groups USING INDEX sqlite_autoindex_groups_1 (id=?)'],
  groupsByIds: ['SEARCH groups USING INDEX sqlite_autoindex_groups_1 (id=?)'],
  seatsOfGroup: ['SEARCH seats USING INDEX sqlite_autoindex_seats_1 (group_id=?)'],
  seatsOfAccount: ['SEARCH seats USING INDEX seats_account (account_id=?)'],
  opsAfter: ['SEARCH ops USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq>?)'],
  opsBySeqs: ['SEARCH ops USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)'],
  editHistory: ['SEARCH ops USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)'],
  entitiesByIds: ['SEARCH entities USING INDEX sqlite_autoindex_entities_1 (group_id=? AND id=?)'],
  entitiesPage: ['SEARCH entities USING INDEX sqlite_autoindex_entities_1 (group_id=? AND id>?)'],
  filesByIds: ['SEARCH files USING INDEX sqlite_autoindex_files_1 (owner_id=? AND id=?)'],
  deviceById: ['SEARCH devices USING INDEX sqlite_autoindex_devices_1 (id=?)'],
  devicesOfAccount: ['SEARCH devices USING INDEX devices_account (account_id=?)'],
  grantsOfDevice: ['SEARCH guest_grants USING INDEX sqlite_autoindex_guest_grants_1 (device_id=?)'],
  grantsOfGroup: ['SEARCH guest_grants USING INDEX guest_grants_group (group_id=?)'],
  accountById: ['SEARCH accounts USING INDEX sqlite_autoindex_accounts_1 (id=?)'],
  authLink: [
    'SEARCH auth_links USING INDEX sqlite_autoindex_auth_links_1 (issuer=? AND subject=?)',
  ],
  passkeyById: ['SEARCH passkeys USING INDEX sqlite_autoindex_passkeys_1 (credential_id=?)'],
  passkeysOfAccount: ['SEARCH passkeys USING INDEX passkeys_account (account_id=?)'],
  recoveryCode: [
    'SEARCH recovery_codes USING INDEX sqlite_autoindex_recovery_codes_1 (code_hash=?)',
  ],
  invitesOfCreator: ['SEARCH invites USING INDEX invites_creator (created_by=?)'],
  dueJobs: ['SEARCH jobs USING INDEX jobs_due (due_at<?)'],
  counterBump: [],
  metaRead: ['SEARCH meta USING INDEX sqlite_autoindex_meta_1 (key=?)'],
};
