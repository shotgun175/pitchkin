/** The SQLite storage classes the ledger uses (spec 7.1): TEXT, INTEGER and BLOB, never REAL. */
export type SqlType = 'TEXT' | 'INTEGER' | 'BLOB';

/** What a foreign key does when its parent row is deleted. */
export type OnDelete = 'CASCADE' | 'SET NULL' | 'NO ACTION';

/** A foreign key, declared only where the child column leads a key or an index (spec 7.1). */
export type ForeignKey = {
  readonly table: string;
  readonly column: string;
  readonly onDelete: OnDelete;
};

/** One column as PRAGMA table_info reports it, plus its foreign key. */
export type ColumnSpec<T extends SqlType = SqlType, N extends boolean = boolean> = {
  readonly type: T;
  readonly notNull: N;
  /** The default as PRAGMA table_info writes it, such as 'USD' in quotes or 0; null for none. */
  readonly default: string | null;
  /** 1-based position in the primary key; 0 when the column is not part of it. */
  readonly pk: number;
  readonly references: ForeignKey | null;
};

/** Options for a column beyond its type. */
type ColumnOptions = {
  readonly default?: string;
  readonly pk?: number;
  readonly references?: ForeignKey;
};

/** A NOT NULL column. */
function req<const T extends SqlType>(type: T, options: ColumnOptions = {}): ColumnSpec<T, true> {
  return {
    type,
    notNull: true,
    default: options.default ?? null,
    pk: options.pk ?? 0,
    references: options.references ?? null,
  };
}

/** A nullable column. */
function opt<const T extends SqlType>(type: T, options: ColumnOptions = {}): ColumnSpec<T, false> {
  return {
    type,
    notNull: false,
    default: options.default ?? null,
    pk: options.pk ?? 0,
    references: options.references ?? null,
  };
}

/** A foreign key to a parent's id-like column. */
function to(table: string, column: string, onDelete: OnDelete): ForeignKey {
  return { table, column, onDelete };
}

const accounts = to('accounts', 'id', 'CASCADE');

/**
 * Every ledger table of spec 7.3, column by column in table order, as migration 0001 creates
 * them. The PRAGMA tests compare the migrated schema with this, and the row types below come
 * from it, so the two cannot drift apart.
 */
export const LEDGER_TABLES = {
  meta: { key: req('TEXT', { pk: 1 }), value: req('TEXT') },
  accounts: {
    id: req('TEXT', { pk: 1 }),
    display_name: req('TEXT'),
    email: opt('TEXT'),
    avatar_file_id: opt('TEXT'),
    default_currency: req('TEXT', { default: "'USD'" }),
    locale: req('TEXT', { default: "'en'" }),
    time_zone: opt('TEXT'),
    role: req('TEXT', { default: "'member'" }),
    status: req('TEXT', { default: "'active'" }),
    merged_into: opt('TEXT'),
    invited_by: opt('TEXT'),
    session_epoch: req('INTEGER', { default: '1' }),
    notify: req('TEXT', { default: "'{}'" }),
    event_seq: req('INTEGER', { default: '0' }),
    rev: req('INTEGER', { default: '1' }),
    pw_updated_at: opt('INTEGER'),
    alerted_at: opt('INTEGER'),
    created_at: req('INTEGER'),
    updated_at: req('INTEGER'),
  },
  auth_links: {
    issuer: req('TEXT', { pk: 1 }),
    subject: req('TEXT', { pk: 2 }),
    account_id: req('TEXT'),
    created_at: req('INTEGER'),
  },
  passkeys: {
    credential_id: req('TEXT', { pk: 1 }),
    account_id: req('TEXT', { references: accounts }),
    public_key: req('BLOB'),
    alg: req('INTEGER'),
    sign_count: req('INTEGER', { default: '0' }),
    transports: opt('TEXT'),
    aaguid: opt('TEXT'),
    backed_up: req('INTEGER', { default: '0' }),
    label: opt('TEXT'),
    created_at: req('INTEGER'),
    last_used_at: opt('INTEGER'),
  },
  recovery_codes: {
    code_hash: req('BLOB', { pk: 1 }),
    account_id: req('TEXT'),
    created_at: req('INTEGER'),
    used_at: opt('INTEGER'),
  },
  devices: {
    id: req('TEXT', { pk: 1 }),
    secret_hash: req('BLOB'),
    kind: req('TEXT'),
    account_id: opt('TEXT', { references: accounts }),
    session_epoch: opt('INTEGER'),
    auth_at: opt('INTEGER'),
    label: opt('TEXT'),
    locale: opt('TEXT'),
    created_at: req('INTEGER'),
    last_seen_at: req('INTEGER'),
    expires_at: req('INTEGER'),
    revoked_at: opt('INTEGER'),
    push_endpoint: opt('TEXT'),
    push_p256dh: opt('TEXT'),
    push_auth: opt('TEXT'),
    push_failures: req('INTEGER', { default: '0' }),
    push_failed_at: opt('INTEGER'),
    ops_day: opt('TEXT'),
    ops_n: req('INTEGER', { default: '0' }),
    ops_bytes: req('INTEGER', { default: '0' }),
    rows_day: opt('TEXT'),
    rows_n: req('INTEGER', { default: '0' }),
    old_secret_hash: opt('BLOB'),
  },
  groups: {
    id: req('TEXT', { pk: 1 }),
    kind: req('TEXT'),
    name: req('TEXT'),
    head_seq: req('INTEGER', { default: '0' }),
    rev: req('INTEGER', { default: '1' }),
    last_seq: req('INTEGER', { default: '0' }),
    balances: req('TEXT', { default: "'{}'" }),
    link_secret: opt('TEXT'),
    link_epoch: req('INTEGER', { default: '1' }),
    join_epoch: req('INTEGER', { default: '0' }),
    epoch: req('INTEGER', { default: '1' }),
    created_by: opt('TEXT'),
    created_at: req('INTEGER'),
    last_activity_at: req('INTEGER'),
    quota_day: opt('TEXT'),
    quota_base_seq: opt('INTEGER'),
    quota_bytes: req('INTEGER', { default: '0' }),
    quota_guest_resets: req('INTEGER', { default: '0' }),
    quota_account_resets: req('INTEGER', { default: '0' }),
    quota_guest_deletes: req('INTEGER', { default: '0' }),
    quota_account_deletes: req('INTEGER', { default: '0' }),
    deleted_at: opt('INTEGER'),
    purge_after: opt('INTEGER'),
    purging_at: opt('INTEGER'),
    bulk_job: opt('TEXT'),
    receipt_bytes: req('INTEGER', { default: '0' }),
  },
  guest_grants: {
    device_id: req('TEXT', { pk: 1, references: to('devices', 'id', 'CASCADE') }),
    group_id: req('TEXT', { pk: 2, references: to('groups', 'id', 'NO ACTION') }),
    seat_id: req('TEXT'),
    link_epoch: req('INTEGER'),
    notify: opt('TEXT'),
    created_at: req('INTEGER'),
    revoked_at: opt('INTEGER'),
  },
  invites: {
    id: req('TEXT', { pk: 1 }),
    secret_hash: req('BLOB'),
    created_by: req('TEXT', { references: accounts }),
    group_id: opt('TEXT'),
    seat_id: opt('TEXT'),
    created_at: req('INTEGER'),
    expires_at: req('INTEGER'),
    used_at: opt('INTEGER'),
    used_by: opt('TEXT'),
    revoked_at: opt('INTEGER'),
  },
  blocks: {
    account_id: req('TEXT', { pk: 1, references: accounts }),
    blocked_id: req('TEXT', { pk: 2 }),
    created_at: req('INTEGER'),
  },
  contacts: {
    account_id: req('TEXT', { pk: 1, references: accounts }),
    id: req('TEXT', { pk: 2 }),
    name: req('TEXT'),
    linked_account_id: opt('TEXT'),
    created_at: req('INTEGER'),
    updated_at: req('INTEGER'),
  },
  contact_seats: {
    account_id: req('TEXT', { pk: 1, references: accounts }),
    group_id: req('TEXT', { pk: 2 }),
    seat_id: req('TEXT', { pk: 3 }),
    contact_id: req('TEXT'),
    created_at: req('INTEGER'),
  },
  account_events: {
    account_id: req('TEXT', { pk: 1, references: accounts }),
    seq: req('INTEGER', { pk: 2 }),
    kind: req('TEXT'),
    device_id: opt('TEXT'),
    payload: opt('TEXT'),
    created_at: req('INTEGER'),
  },
  seats: {
    group_id: req('TEXT', { pk: 1, references: to('groups', 'id', 'NO ACTION') }),
    id: req('TEXT', { pk: 2 }),
    name: req('TEXT'),
    account_id: opt('TEXT', { references: to('accounts', 'id', 'SET NULL') }),
    household: opt('TEXT'),
    status: req('TEXT', { default: "'active'" }),
    merged_into: opt('TEXT'),
    rev: req('INTEGER', { default: '1' }),
    last_seq: req('INTEGER'),
    created_seq: req('INTEGER'),
    created_op_id: req('TEXT'),
    claimed_at: opt('INTEGER'),
    created_at: req('INTEGER'),
  },
  ops: {
    group_id: req('TEXT', { pk: 1, references: to('groups', 'id', 'NO ACTION') }),
    seq: req('INTEGER', { pk: 2 }),
    op_id: req('TEXT'),
    bundle_id: opt('TEXT'),
    kind: req('TEXT'),
    entity_kind: req('TEXT'),
    entity_id: req('TEXT'),
    rev: req('INTEGER'),
    prev_seq: opt('INTEGER'),
    undoes_seq: opt('INTEGER'),
    actor_seat_id: opt('TEXT'),
    actor_kind: req('TEXT'),
    device_id: opt('TEXT'),
    state: req('TEXT'),
    patch: opt('TEXT'),
    delta: opt('TEXT'),
    client_at: opt('INTEGER'),
    created_at: req('INTEGER'),
    schema_v: req('INTEGER', { default: '1' }),
    redacted_at: opt('INTEGER'),
  },
  entities: {
    group_id: req('TEXT', { pk: 1, references: to('groups', 'id', 'NO ACTION') }),
    id: req('TEXT', { pk: 2 }),
    kind: req('TEXT'),
    rev: req('INTEGER'),
    last_seq: req('INTEGER'),
    last_op_id: req('TEXT'),
    created_seq: req('INTEGER'),
    deleted: req('INTEGER', { default: '0' }),
    effect: opt('TEXT'),
    file_ids: opt('TEXT'),
    parent_id: opt('TEXT'),
    updated_at: req('INTEGER'),
  },
  files: {
    owner_id: req('TEXT', { pk: 1 }),
    id: req('TEXT', { pk: 2 }),
    status: req('TEXT'),
    purged_at: opt('INTEGER'),
    purpose: opt('TEXT'),
    entity_id: opt('TEXT'),
    slot: opt('INTEGER'),
    parts: opt('INTEGER'),
    mime: opt('TEXT'),
    bytes: opt('INTEGER'),
    sha256: opt('BLOB'),
    width: opt('INTEGER'),
    height: opt('INTEGER'),
    pages: opt('INTEGER'),
    scan_status: opt('TEXT'),
    scan: opt('TEXT'),
    scan_model: opt('TEXT'),
    created_by_seat: opt('TEXT'),
    created_by_device: opt('TEXT'),
    created_at: opt('INTEGER'),
    detached_at: opt('INTEGER'),
  },
  receipt_slots: {
    slot: req('INTEGER', { pk: 1 }),
    binding: req('TEXT'),
    status: req('TEXT'),
    bytes_used: req('INTEGER', { default: '0' }),
    file_count: req('INTEGER', { default: '0' }),
    created_at: req('INTEGER'),
  },
  jobs: {
    id: req('TEXT', { pk: 1 }),
    kind: req('TEXT'),
    due_at: req('INTEGER'),
    group_id: opt('TEXT'),
    ref_id: opt('TEXT'),
    payload: opt('TEXT'),
    attempts: req('INTEGER', { default: '0' }),
    locked_until: opt('INTEGER'),
    last_error: opt('TEXT'),
    rank: req('INTEGER', { default: '2' }),
    created_at: req('INTEGER'),
  },
  fx_rates: {
    day: req('TEXT', { pk: 1 }),
    base: req('TEXT'),
    rates: req('TEXT'),
    source: req('TEXT'),
    fetched_at: req('INTEGER'),
  },
  counters: {
    bucket: req('TEXT', { pk: 1 }),
    window_start: req('INTEGER', { pk: 2 }),
    n: req('INTEGER'),
    expires_at: req('INTEGER'),
  },
  usage_daily: {
    day: req('TEXT', { pk: 1 }),
    metric: req('TEXT', { pk: 2 }),
    value: req('INTEGER'),
  },
  batch_guard: { ok: req('INTEGER') },
} as const;

/** The ledger's secondary indexes; every other lookup uses a primary key. */
export const LEDGER_INDEXES = {
  accounts_email: { table: 'accounts', columns: ['email'], partial: true },
  passkeys_account: { table: 'passkeys', columns: ['account_id'], partial: false },
  devices_account: { table: 'devices', columns: ['account_id'], partial: true },
  guest_grants_group: {
    table: 'guest_grants',
    columns: ['group_id', 'link_epoch'],
    partial: false,
  },
  invites_creator: { table: 'invites', columns: ['created_by'], partial: false },
  seats_account: { table: 'seats', columns: ['account_id', 'group_id'], partial: true },
  seats_active: {
    table: 'seats',
    columns: ['group_id', 'account_id', 'id', 'name'],
    partial: true,
  },
  jobs_group: { table: 'jobs', columns: ['group_id'], partial: true },
  jobs_alert: { table: 'jobs', columns: ['ref_id', 'rank', 'due_at'], partial: true },
  jobs_heavy: { table: 'jobs', columns: ['due_at'], partial: true },
  jobs_light: { table: 'jobs', columns: ['due_at'], partial: true },
} as const;

/**
 * The two tables of a receipt database (spec 7.4). The owner leads the key of blobs, because phones choose
 * the ids of files.
 */
export const RECEIPT_TABLES = {
  blobs: {
    owner_id: req('TEXT', { pk: 1 }),
    file_id: req('TEXT', { pk: 2 }),
    part: req('INTEGER', { default: '0', pk: 3 }),
    data: req('TEXT'),
    created_at: req('INTEGER'),
  },
  slot_meta: {
    environment: req('TEXT'),
    slot: req('INTEGER', { pk: 1 }),
  },
} as const;

/** A ledger table's name. */
export type LedgerTable = keyof typeof LEDGER_TABLES;

/** The JavaScript value D1 returns for a storage class: BLOBs come back as arrays of byte values. */
type ValueOf<C extends ColumnSpec> =
  | (C['type'] extends 'TEXT' ? string : C['type'] extends 'INTEGER' ? number : number[])
  | (C['notNull'] extends true ? never : null);

/** A row of a table, as D1 returns it. */
export type RowOf<T extends Record<string, ColumnSpec>> = {
  -readonly [K in keyof T]: ValueOf<T[K]>;
};

/** The hand-written row types of the ledger, one per table (spec 7.1). */
export type MetaRow = RowOf<typeof LEDGER_TABLES.meta>;
export type AccountRow = RowOf<typeof LEDGER_TABLES.accounts>;
export type AuthLinkRow = RowOf<typeof LEDGER_TABLES.auth_links>;
export type PasskeyRow = RowOf<typeof LEDGER_TABLES.passkeys>;
export type RecoveryCodeRow = RowOf<typeof LEDGER_TABLES.recovery_codes>;
export type DeviceRow = RowOf<typeof LEDGER_TABLES.devices>;
export type GroupRow = RowOf<typeof LEDGER_TABLES.groups>;
export type GuestGrantRow = RowOf<typeof LEDGER_TABLES.guest_grants>;
export type InviteRow = RowOf<typeof LEDGER_TABLES.invites>;
export type BlockRow = RowOf<typeof LEDGER_TABLES.blocks>;
export type ContactRow = RowOf<typeof LEDGER_TABLES.contacts>;
export type ContactSeatRow = RowOf<typeof LEDGER_TABLES.contact_seats>;
export type AccountEventRow = RowOf<typeof LEDGER_TABLES.account_events>;
export type SeatRow = RowOf<typeof LEDGER_TABLES.seats>;
export type OpRow = RowOf<typeof LEDGER_TABLES.ops>;
export type EntityRow = RowOf<typeof LEDGER_TABLES.entities>;
export type FileRow = RowOf<typeof LEDGER_TABLES.files>;
export type ReceiptSlotRow = RowOf<typeof LEDGER_TABLES.receipt_slots>;
export type JobRow = RowOf<typeof LEDGER_TABLES.jobs>;
export type FxRateRow = RowOf<typeof LEDGER_TABLES.fx_rates>;
export type CounterRow = RowOf<typeof LEDGER_TABLES.counters>;
export type UsageDailyRow = RowOf<typeof LEDGER_TABLES.usage_daily>;
export type BatchGuardRow = RowOf<typeof LEDGER_TABLES.batch_guard>;

/** The row types of a receipt database, one per table (spec 7.4). */
export type BlobRow = RowOf<typeof RECEIPT_TABLES.blobs>;
export type SlotMetaRow = RowOf<typeof RECEIPT_TABLES.slot_meta>;
