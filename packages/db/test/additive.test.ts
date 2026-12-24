import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { LEDGER_TABLES } from '../src/rows';
import { HOT_STATEMENTS, SWEEP_STATEMENTS } from '../src/statements';

// Migrations only add, and reach the database before the code that knows them. So the code of the last
// release goes on for a while, and again after a rollback, on tables with columns it never heard of.

const STATEMENTS = Object.entries({ ...HOT_STATEMENTS, ...SWEEP_STATEMENTS });

/** Binds a value to every parameter of a statement. */
function bound(sql: string): D1PreparedStatement {
  const count = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map(([, n]) => Number(n)));
  return env.LEDGER.prepare(sql).bind(...Array.from({ length: count }, () => 1));
}

/** The columns that a statement gives, or null for one that writes. */
async function columnsOf(sql: string): Promise<string[] | null> {
  if (/^(?:INSERT|UPDATE|DELETE)\b/m.test(sql)) return null;
  const [names = []] = await bound(sql).raw({ columnNames: true });
  return names;
}

/** One more column for each table. */
const ADDED = [
  'ALTER TABLE meta ADD COLUMN added TEXT NULL',
  'ALTER TABLE accounts ADD COLUMN added TEXT NULL',
  'ALTER TABLE auth_links ADD COLUMN added TEXT NULL',
  'ALTER TABLE passkeys ADD COLUMN added TEXT NULL',
  'ALTER TABLE recovery_codes ADD COLUMN added TEXT NULL',
  'ALTER TABLE devices ADD COLUMN added TEXT NULL',
  'ALTER TABLE groups ADD COLUMN added TEXT NULL',
  'ALTER TABLE guest_grants ADD COLUMN added TEXT NULL',
  'ALTER TABLE invites ADD COLUMN added TEXT NULL',
  'ALTER TABLE blocks ADD COLUMN added TEXT NULL',
  'ALTER TABLE contacts ADD COLUMN added TEXT NULL',
  'ALTER TABLE contact_seats ADD COLUMN added TEXT NULL',
  'ALTER TABLE account_events ADD COLUMN added TEXT NULL',
  'ALTER TABLE seats ADD COLUMN added TEXT NULL',
  'ALTER TABLE ops ADD COLUMN added TEXT NULL',
  'ALTER TABLE entities ADD COLUMN added TEXT NULL',
  'ALTER TABLE files ADD COLUMN added TEXT NULL',
  'ALTER TABLE receipt_slots ADD COLUMN added TEXT NULL',
  'ALTER TABLE jobs ADD COLUMN added TEXT NULL',
  'ALTER TABLE fx_rates ADD COLUMN added TEXT NULL',
  'ALTER TABLE counters ADD COLUMN added TEXT NULL',
  'ALTER TABLE usage_daily ADD COLUMN added TEXT NULL',
  'ALTER TABLE batch_guard ADD COLUMN added TEXT NULL',
];

const before = new Map<string, string[] | null>();
beforeAll(async () => {
  for (const [name, sql] of STATEMENTS) before.set(name, await columnsOf(sql));
  await env.LEDGER.batch(ADDED.map((sql) => env.LEDGER.prepare(sql)));
});

describe('a column that a later migration adds to every table', () => {
  it.each(STATEMENTS)('leaves %s as it is', async (name, sql) => {
    await bound(`EXPLAIN ${sql}`).all();
    expect(await columnsOf(sql)).toEqual(before.get(name));
  });

  it('is added to each of them', () => {
    const tables = ADDED.map((sql) => sql.split(' ')[2]);
    expect(tables.sort()).toEqual(Object.keys(LEDGER_TABLES).sort());
  });

  it('is there, and most statements do read', async () => {
    expect(await columnsOf('SELECT * FROM ops')).toContain('added');
    expect([...before.values()].filter((names) => names !== null).length).toBeGreaterThan(50);
  });
});
