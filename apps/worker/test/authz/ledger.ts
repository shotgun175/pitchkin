import { env } from 'cloudflare:workers';
import { dumpAll, type Dump, type TableName } from '../helpers/db';

/** What names a row in each table. */
const KEYS: Record<TableName, readonly string[]> = {
  meta: ['key'],
  accounts: ['id'],
  auth_links: ['issuer', 'subject'],
  passkeys: ['credential_id'],
  recovery_codes: ['code_hash'],
  devices: ['id'],
  groups: ['id'],
  guest_grants: ['device_id', 'group_id'],
  invites: ['id'],
  blocks: ['account_id', 'blocked_id'],
  contacts: ['account_id', 'id'],
  contact_seats: ['account_id', 'group_id', 'seat_id'],
  account_events: ['account_id', 'seq'],
  seats: ['group_id', 'id'],
  ops: ['group_id', 'seq'],
  entities: ['group_id', 'id'],
  files: ['owner_id', 'id'],
  receipt_slots: ['slot'],
  jobs: ['id'],
  fx_rates: ['day'],
  counters: ['bucket', 'window_start'],
  usage_daily: ['day', 'metric'],
  batch_guard: ['ok'],
};

/** The tables a request can write to, parents first: how each is kept, emptied and filled again. */
const COPIES = [
  [
    'CREATE TABLE kept_meta AS SELECT * FROM meta',
    'DELETE FROM meta',
    'INSERT INTO meta SELECT * FROM kept_meta',
  ],
  [
    'CREATE TABLE kept_accounts AS SELECT * FROM accounts',
    'DELETE FROM accounts',
    'INSERT INTO accounts SELECT * FROM kept_accounts',
  ],
  [
    'CREATE TABLE kept_auth_links AS SELECT * FROM auth_links',
    'DELETE FROM auth_links',
    'INSERT INTO auth_links SELECT * FROM kept_auth_links',
  ],
  [
    'CREATE TABLE kept_passkeys AS SELECT * FROM passkeys',
    'DELETE FROM passkeys',
    'INSERT INTO passkeys SELECT * FROM kept_passkeys',
  ],
  [
    'CREATE TABLE kept_recovery_codes AS SELECT * FROM recovery_codes',
    'DELETE FROM recovery_codes',
    'INSERT INTO recovery_codes SELECT * FROM kept_recovery_codes',
  ],
  [
    'CREATE TABLE kept_devices AS SELECT * FROM devices',
    'DELETE FROM devices',
    'INSERT INTO devices SELECT * FROM kept_devices',
  ],
  [
    'CREATE TABLE kept_groups AS SELECT * FROM groups',
    'DELETE FROM groups',
    'INSERT INTO groups SELECT * FROM kept_groups',
  ],
  [
    'CREATE TABLE kept_guest_grants AS SELECT * FROM guest_grants',
    'DELETE FROM guest_grants',
    'INSERT INTO guest_grants SELECT * FROM kept_guest_grants',
  ],
  [
    'CREATE TABLE kept_invites AS SELECT * FROM invites',
    'DELETE FROM invites',
    'INSERT INTO invites SELECT * FROM kept_invites',
  ],
  [
    'CREATE TABLE kept_blocks AS SELECT * FROM blocks',
    'DELETE FROM blocks',
    'INSERT INTO blocks SELECT * FROM kept_blocks',
  ],
  [
    'CREATE TABLE kept_contacts AS SELECT * FROM contacts',
    'DELETE FROM contacts',
    'INSERT INTO contacts SELECT * FROM kept_contacts',
  ],
  [
    'CREATE TABLE kept_contact_seats AS SELECT * FROM contact_seats',
    'DELETE FROM contact_seats',
    'INSERT INTO contact_seats SELECT * FROM kept_contact_seats',
  ],
  [
    'CREATE TABLE kept_account_events AS SELECT * FROM account_events',
    'DELETE FROM account_events',
    'INSERT INTO account_events SELECT * FROM kept_account_events',
  ],
  [
    'CREATE TABLE kept_seats AS SELECT * FROM seats',
    'DELETE FROM seats',
    'INSERT INTO seats SELECT * FROM kept_seats',
  ],
  [
    'CREATE TABLE kept_ops AS SELECT * FROM ops',
    'DELETE FROM ops',
    'INSERT INTO ops SELECT * FROM kept_ops',
  ],
  [
    'CREATE TABLE kept_entities AS SELECT * FROM entities',
    'DELETE FROM entities',
    'INSERT INTO entities SELECT * FROM kept_entities',
  ],
  [
    'CREATE TABLE kept_files AS SELECT * FROM files',
    'DELETE FROM files',
    'INSERT INTO files SELECT * FROM kept_files',
  ],
  [
    'CREATE TABLE kept_jobs AS SELECT * FROM jobs',
    'DELETE FROM jobs',
    'INSERT INTO jobs SELECT * FROM kept_jobs',
  ],
  [
    'CREATE TABLE kept_counters AS SELECT * FROM counters',
    'DELETE FROM counters',
    'INSERT INTO counters SELECT * FROM kept_counters',
  ],
  [
    'CREATE TABLE kept_usage_daily AS SELECT * FROM usage_daily',
    'DELETE FROM usage_daily',
    'INSERT INTO usage_daily SELECT * FROM kept_usage_daily',
  ],
] as const;

const prepared = (sql: string): D1PreparedStatement => env.LEDGER.prepare(sql);

/** The ledger as it was kept. */
let kept: Dump | null = null;

/** Keeps the ledger as it is now, to go back to. */
export async function keepLedger(): Promise<Dump> {
  await env.LEDGER.batch(COPIES.map(([keep]) => prepared(keep)));
  kept = await dumpAll();
  return kept;
}

/** The tables that no request writes to, so that they are not kept. */
const NOT_KEPT: ReadonlySet<TableName> = new Set(['receipt_slots', 'fx_rates', 'batch_guard']);

/** Puts the ledger back to what was kept. */
async function restoreLedger(): Promise<void> {
  await env.LEDGER.batch([
    ...COPIES.map(([, empty]) => prepared(empty)).reverse(),
    ...COPIES.map(([, , fill]) => prepared(fill)),
  ]);
}

/** One row that is not as it was: added without before, gone without after, else with what differs. */
export type Change = {
  table: TableName;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  /** The columns that differ; none for a row that was added or is gone. */
  columns: string[];
};

type Row = Record<string, unknown>;

/** The rows of a table by their keys. */
const byKey = (table: TableName, rows: readonly Row[]): Map<string, Row> =>
  new Map(rows.map((row) => [JSON.stringify(KEYS[table].map((column) => row[column])), row]));

/** What differs between two states of the ledger. */
export function changesBetween(before: Dump, after: Dump): Change[] {
  return (Object.keys(KEYS) as TableName[]).flatMap((table) => {
    if (JSON.stringify(before[table]) === JSON.stringify(after[table])) return [];
    const [old, now] = [byKey(table, before[table]), byKey(table, after[table])];
    return [...new Set([...old.keys(), ...now.keys()])].flatMap((key): Change[] => {
      const [was, is] = [old.get(key) ?? null, now.get(key) ?? null];
      if (was === null || is === null) return [{ table, before: was, after: is, columns: [] }];
      const columns = Object.keys(is).filter(
        (column) => JSON.stringify(is[column]) !== JSON.stringify(was[column]),
      );
      return columns.length === 0 ? [] : [{ table, before: was, after: is, columns }];
    });
  });
}

/** Gives what changed since a state of the ledger, by default the one that was kept, and goes back to it. */
export async function takeChanges(since = kept): Promise<Change[]> {
  if (kept === null || since === null) throw new Error('the ledger was not kept');
  const now = await dumpAll();
  const changes = changesBetween(since, now);
  const lost = changes.find(({ table }) => NOT_KEPT.has(table));
  if (lost !== undefined) throw new Error(`nothing puts ${lost.table} back`);
  if (changes.length > 0 || since !== kept) await restoreLedger();
  return changes;
}
