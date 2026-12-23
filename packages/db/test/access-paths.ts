import type { HotStatement } from '../src/statements';

/**
 * Every SEARCH line of each hot statement's plan, in its order, read from SQLite's EXPLAIN QUERY PLAN on
 * migration 0001 and named by the statement's own aliases. A key search through an automatic index is
 * sqlite_autoindex_<table>_1; the six named indexes are the schema's. An insert that only reads its
 * list has none; the foreign key checks of insertGroups stay out.
 */
export const ACCESS_PATHS: Readonly<Record<HotStatement, readonly string[]>> = {
  groupHead: ['SEARCH groups USING INDEX sqlite_autoindex_groups_1 (id=?)'],
  seatsOfGroup: ['SEARCH seats USING INDEX sqlite_autoindex_seats_1 (group_id=?)'],
  opsBySeqs: ['SEARCH ops USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)'],
  editHistory: [
    'SEARCH ops USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)',
    'SEARCH ops USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)',
  ],
  entitiesByIds: ['SEARCH entities USING INDEX sqlite_autoindex_entities_1 (group_id=? AND id=?)'],
  filesByIds: ['SEARCH files USING INDEX sqlite_autoindex_files_1 (owner_id=? AND id=?)'],
  devicesOfAccount: ['SEARCH devices USING INDEX devices_account (account_id=?)'],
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
  metaRead: ['SEARCH meta USING INDEX sqlite_autoindex_meta_1 (key=?)'],
  sessionRead: [
    'SEARCH d USING INDEX sqlite_autoindex_devices_1 (id=?)',
    'SEARCH a USING INDEX sqlite_autoindex_accounts_1 (id=?) LEFT-JOIN',
  ],
  membership: [
    'SEARCH s USING INDEX seats_account (account_id=?)',
    'SEARCH g USING INDEX sqlite_autoindex_groups_1 (id=?)',
    'SEARCH gg USING INDEX sqlite_autoindex_guest_grants_1 (device_id=?)',
    'SEARCH s USING INDEX sqlite_autoindex_seats_1 (group_id=? AND id=?)',
    'SEARCH g USING INDEX sqlite_autoindex_groups_1 (id=?)',
  ],
  membershipOne: [
    'SEARCH g USING INDEX sqlite_autoindex_groups_1 (id=?)',
    'SEARCH s USING INDEX sqlite_autoindex_seats_1 (group_id=?)',
    'SEARCH g USING INDEX sqlite_autoindex_groups_1 (id=?)',
    'SEARCH gg USING INDEX sqlite_autoindex_guest_grants_1 (device_id=? AND group_id=?)',
    'SEARCH s USING INDEX sqlite_autoindex_seats_1 (group_id=? AND id=?)',
  ],
  goneReasons: [
    'SEARCH g USING INDEX sqlite_autoindex_groups_1 (id=?) LEFT-JOIN',
    'SEARCH gg USING INDEX sqlite_autoindex_guest_grants_1 (device_id=? AND group_id=?) LEFT-JOIN',
    'SEARCH s USING INDEX sqlite_autoindex_seats_1 (group_id=? AND id=?) LEFT-JOIN',
    'SEARCH own USING INDEX sqlite_autoindex_seats_1 (group_id=? AND id=?) LEFT-JOIN',
    'SEARCH seats USING INDEX sqlite_autoindex_seats_1 (group_id=?)',
  ],
  groupsByIds: [
    'SEARCH g USING INDEX sqlite_autoindex_groups_1 (id=?)',
    'SEARCH o USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?) LEFT-JOIN',
  ],
  grantCounts: [
    'SEARCH g USING INDEX sqlite_autoindex_groups_1 (id=?)',
    'SEARCH gg USING INDEX guest_grants_group (group_id=?)',
  ],
  pull: ['SEARCH o USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq>? AND seq<?)'],
  writeEntities: [
    'SEARCH e USING INDEX sqlite_autoindex_entities_1 (group_id=? AND id=?)',
    'SEARCH o USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)',
    'SEARCH f USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)',
  ],
  writeSeats: ['SEARCH s USING INDEX sqlite_autoindex_seats_1 (group_id=?)'],
  writeGroups: ['SEARCH o USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)'],
  opsAt: ['SEARCH o USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)'],
  sinceBase: [
    'SEARCH o USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)',
    'SEARCH o USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)',
  ],
  guardHeads: ['SEARCH g USING INDEX sqlite_autoindex_groups_1 (id=?) LEFT-JOIN'],
  guardRevs: ['SEARCH e USING INDEX sqlite_autoindex_entities_1 (group_id=? AND id=?) LEFT-JOIN'],
  guardSeatRevs: ['SEARCH s USING INDEX sqlite_autoindex_seats_1 (group_id=? AND id=?) LEFT-JOIN'],
  guardOnce: ['SEARCH meta USING INDEX sqlite_autoindex_meta_1 (key=?)'],
  insertGroups: [],
  insertOps: [],
  rewriteOps: ['SEARCH ops USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)'],
  insertEntities: [],
  updateEntities: ['SEARCH entities USING INDEX sqlite_autoindex_entities_1 (group_id=? AND id=?)'],
  insertSeats: [],
  updateSeats: ['SEARCH seats USING INDEX sqlite_autoindex_seats_1 (group_id=? AND id=?)'],
  updateGroups: ['SEARCH groups USING INDEX sqlite_autoindex_groups_1 (id=?)'],
  upsertJobs: [],
  deleteJobs: ['SEARCH jobs USING INDEX sqlite_autoindex_jobs_1 (id=?)'],
  insertEvents: ['SEARCH a USING INDEX sqlite_autoindex_accounts_1 (id=?)'],
  bumpEventSeq: ['SEARCH accounts USING INDEX sqlite_autoindex_accounts_1 (id=?)'],
  endGrants: [
    'SEARCH guest_grants USING INDEX guest_grants_group (group_id=?)',
    'SEARCH g USING INDEX sqlite_autoindex_groups_1 (id=?)',
  ],
  clearOrphanPush: [
    'SEARCH devices USING INDEX sqlite_autoindex_devices_1 (id=?)',
    'SEARCH gg USING INDEX guest_grants_group (group_id=?)',
    'SEARCH live USING INDEX sqlite_autoindex_guest_grants_1 (device_id=?)',
    'SEARCH s USING INDEX sqlite_autoindex_seats_1 (group_id=? AND id=?)',
    'SEARCH g USING INDEX sqlite_autoindex_groups_1 (id=?)',
  ],
  takeOps: ['SEARCH devices USING INDEX sqlite_autoindex_devices_1 (id=?)'],
  takeRows: ['SEARCH devices USING INDEX sqlite_autoindex_devices_1 (id=?)'],
  counterTake: [],
  startCounters: [],
  grantOf: [
    'SEARCH guest_grants USING INDEX sqlite_autoindex_guest_grants_1 (device_id=? AND group_id=?)',
  ],
  insertDevice: [],
  upsertGrant: [],
  countersRead: ['SEARCH n USING INDEX sqlite_autoindex_counters_1 (bucket=? AND window_start=?)'],
  bootstrapPage: [
    'SEARCH e USING INDEX sqlite_autoindex_entities_1 (group_id=? AND id>?)',
    'SEARCH o USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)',
  ],
  recentOps: [
    'SEARCH ops USING INDEX sqlite_autoindex_ops_1 (group_id=?)',
    'SEARCH ops USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq=?)',
  ],
  seatsAndFiles: [
    'SEARCH seats USING INDEX sqlite_autoindex_seats_1 (group_id=?)',
    'SEARCH files USING INDEX sqlite_autoindex_files_1 (owner_id=?)',
  ],
  historyPage: ['SEARCH ops USING INDEX sqlite_autoindex_ops_1 (group_id=? AND seq<?)'],
  accountEvents: [
    'SEARCH account_events USING INDEX sqlite_autoindex_account_events_1 (account_id=? AND seq>?)',
  ],
  accountSet: [
    'SEARCH accounts USING INDEX sqlite_autoindex_accounts_1 (id=?)',
    'SEARCH contacts USING INDEX sqlite_autoindex_contacts_1 (account_id=?)',
    'SEARCH contact_seats USING INDEX sqlite_autoindex_contact_seats_1 (account_id=?)',
    'SEARCH blocks USING INDEX sqlite_autoindex_blocks_1 (account_id=?)',
    'SEARCH invites USING INDEX invites_creator (created_by=?)',
  ],
  slide: ['SEARCH devices USING INDEX sqlite_autoindex_devices_1 (id=?)'],
  leaseJobs: [
    'SEARCH jobs USING INDEX sqlite_autoindex_jobs_1 (id=?)',
    'SEARCH jobs USING INDEX jobs_due (due_at<?)',
    'SEARCH jobs USING INDEX jobs_due (due_at<?)',
  ],
  releaseJobs: ['SEARCH jobs USING INDEX sqlite_autoindex_jobs_1 (id=?)'],
  finishJobs: ['SEARCH jobs USING INDEX sqlite_autoindex_jobs_1 (id=?)'],
  usageUpsert: [],
  usageSet: [],
};
