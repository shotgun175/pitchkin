import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { RECEIPT_TABLES } from '../src/rows';

/** The tables and indexes that the migrations made, with the SQL of each. */
async function schema(): Promise<{ type: string; name: string; sql: string | null }[]> {
  const query =
    "SELECT type, name, sql FROM sqlite_master WHERE substr(name, 1, 4) <> '_cf_' AND substr(name, 1, 7) <> 'sqlite_' AND name <> 'd1_migrations' ORDER BY type, name";
  return (
    await env.RECEIPTS.prepare(query).all<{ type: string; name: string; sql: string | null }>()
  ).results;
}

/** Every row of both tables. */
async function contents(): Promise<unknown[][]> {
  const read = await env.RECEIPTS.batch([
    env.RECEIPTS.prepare('SELECT * FROM blobs ORDER BY owner_id, file_id, part'),
    env.RECEIPTS.prepare('SELECT * FROM slot_meta ORDER BY slot'),
  ]);
  return read.map(({ results }) => results);
}

describe('the migration of a receipt database (spec 7.4)', () => {
  it('makes exactly the two tables that rows.ts describes, and no index beside their keys', async () => {
    expect((await schema()).map(({ type, name }) => `${type} ${name}`)).toEqual(
      Object.keys(RECEIPT_TABLES)
        .sort()
        .map((name) => `table ${name}`),
    );
    for (const [table, columns] of Object.entries(RECEIPT_TABLES)) {
      const { results } = await env.RECEIPTS.prepare('SELECT * FROM pragma_table_info(?1)')
        .bind(table)
        .all<Record<string, unknown>>();
      expect(
        results.map((c) => [c['name'], c['type'], c['notnull'] === 1, c['dflt_value'], c['pk']]),
        table,
      ).toEqual(
        Object.entries(columns).map(([name, spec]) => [
          ...[name, spec.type, spec.notNull, spec.default, spec.pk],
        ]),
      );
    }
  });

  it('declares every key column NOT NULL, and the owner of a file as the first part of its key', async () => {
    const { results } = await env.RECEIPTS.prepare(
      `SELECT t.name || '.' || c.name AS name, c."notnull" AS filled FROM sqlite_master t JOIN pragma_table_info(t.name) c
WHERE t.type = 'table' AND t.name IN ('blobs', 'slot_meta') AND c.pk > 0 ORDER BY t.name, c.pk`,
    ).all<{ name: string; filled: number }>();
    expect(results).toEqual(
      ['blobs.owner_id', 'blobs.file_id', 'blobs.part', 'slot_meta.slot'].map((name) => ({
        name,
        filled: 1,
      })),
    );
  });

  it('runs a second time without an error, and leaves the rows that are there', async () => {
    await env.RECEIPTS.batch([
      env.RECEIPTS.prepare(
        "INSERT INTO blobs (owner_id, file_id, part, data, created_at) VALUES ('g1', 'f1', 0, 'AAAA', 1)",
      ),
      env.RECEIPTS.prepare("INSERT INTO slot_meta (environment, slot) VALUES ('dev', 1)"),
    ]);
    const [objects, rows] = [await schema(), await contents()];
    expect(rows.map((of) => of.length)).toEqual([1, 1]);
    expect(env.RECEIPTS_MIGRATIONS.map(({ name }) => name)).toEqual(['0001_init.sql']);
    for (const { queries } of env.RECEIPTS_MIGRATIONS)
      for (const query of queries) await env.RECEIPTS.prepare(query).run();
    expect(await schema()).toEqual(objects);
    expect(await contents()).toEqual(rows);
  });
});
