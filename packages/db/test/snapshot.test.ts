import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { LEDGER_INDEXES, LEDGER_TABLES, RECEIPT_TABLES } from '../src/rows';

/** Collapses runs of whitespace, so two ways of splitting a migration into statements compare equal. */
function collapse(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

/** The CREATE statements of one migration set's section of packages/db/schema.snapshot.sql. */
function section(snapshot: string, set: string): string[] {
  const chunk = snapshot.split(/^-- set: /m).find((part) => part.startsWith(`${set}\n`)) ?? '';
  return chunk
    .slice(set.length + 1)
    .split(/;\s*(?:\n|$)/)
    .map(collapse)
    .filter((sql) => sql.startsWith('CREATE '));
}

describe('the schema snapshot (spec 12.4)', () => {
  it.each([
    ['ledger', env.LEDGER, { ...LEDGER_TABLES, ...LEDGER_INDEXES }],
    ['receipts', env.RECEIPTS, RECEIPT_TABLES],
  ])('is what the %s migrations build on local D1, object for object', async (set, db, objects) => {
    // The database's own objects: SQLite's, D1's and the migration log are left out.
    const built = await db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_' AND name <> 'd1_migrations'",
      )
      .all<{
        sql: string;
      }>();
    const fromD1 = built.results.map((row) => collapse(row.sql)).sort();
    expect(fromD1).toHaveLength(Object.keys(objects).length);
    expect(fromD1).toEqual(section(env.SCHEMA_SNAPSHOT, set).sort());
  });
});
