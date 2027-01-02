import { env } from 'cloudflare:workers';
import { LEDGER_TABLES } from '@pitchkin/db';
import { d1Db, type Db } from '../../src/ports/db';

/** Every table of the ledger, each with the statement that reads all of it. */
export const EVERY_TABLE = [
  ['meta', 'SELECT * FROM meta'],
  ['accounts', 'SELECT * FROM accounts'],
  ['auth_links', 'SELECT * FROM auth_links'],
  ['passkeys', 'SELECT * FROM passkeys'],
  ['recovery_codes', 'SELECT * FROM recovery_codes'],
  ['devices', 'SELECT * FROM devices'],
  ['groups', 'SELECT * FROM groups'],
  ['guest_grants', 'SELECT * FROM guest_grants'],
  ['invites', 'SELECT * FROM invites'],
  ['blocks', 'SELECT * FROM blocks'],
  ['contacts', 'SELECT * FROM contacts'],
  ['contact_seats', 'SELECT * FROM contact_seats'],
  ['account_events', 'SELECT * FROM account_events'],
  ['seats', 'SELECT * FROM seats'],
  ['ops', 'SELECT * FROM ops'],
  ['entities', 'SELECT * FROM entities'],
  ['files', 'SELECT * FROM files'],
  ['receipt_slots', 'SELECT * FROM receipt_slots'],
  ['jobs', 'SELECT * FROM jobs'],
  ['fx_rates', 'SELECT * FROM fx_rates'],
  ['counters', 'SELECT * FROM counters'],
  ['usage_daily', 'SELECT * FROM usage_daily'],
  ['batch_guard', 'SELECT * FROM batch_guard'],
] as const;

/** A ledger table's name. */
export type TableName = (typeof EVERY_TABLE)[number][0];

/** The rows of every table, by its name. */
export type Dump = Record<TableName, Record<string, unknown>[]>;

/** The local ledger behind the port the Worker uses, not counted. */
export function ledger(): Db {
  return d1Db(env.LEDGER);
}

/** A row without the columns that this code does not know, which a later migration may have added. */
export const known = (table: TableName, row: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(row).filter(([column]) => Object.hasOwn(LEDGER_TABLES[table], column)),
  );

/** Reads every row of every ledger table. */
export async function dumpAll(): Promise<Dump> {
  const results = await env.LEDGER.batch<Record<string, unknown>>(
    EVERY_TABLE.map(([, sql]) => env.LEDGER.prepare(sql)),
  );
  return Object.fromEntries(
    EVERY_TABLE.map(([table], index) => [
      table,
      (results[index]?.results ?? []).map((row) => known(table, row)),
    ]),
  ) as Dump;
}
