import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { LEDGER_INDEXES, LEDGER_TABLES } from '../src/rows';

type ColumnInfo = {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
};
type ForeignKeyInfo = { table: string; from: string; to: string; on_delete: string };

/** Runs a read on the ledger with its values bound and returns its rows. */
async function rows<T>(sql: string, ...values: string[]): Promise<T[]> {
  return (
    await env.LEDGER.prepare(sql)
      .bind(...values)
      .all<T>()
  ).results;
}

/** Counts the rows a query returns in its n column. */
async function count(sql: string): Promise<unknown> {
  return env.LEDGER.prepare(sql).first('n');
}

describe('the ledger schema (spec 7.1, 7.3, 12.4)', () => {
  it('creates exactly the tables of spec 7.3', async () => {
    // The ledger's own tables: SQLite's, D1's and the migration log are left out.
    const tables = await rows<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_' AND name <> 'd1_migrations' ORDER BY name",
    );
    expect(tables.map((row) => row.name)).toEqual(Object.keys(LEDGER_TABLES).sort());
  });

  it('matches rows.ts column by column: name, type, NOT NULL, default and key position', async () => {
    for (const [table, columns] of Object.entries(LEDGER_TABLES)) {
      const info = await rows<ColumnInfo>('SELECT * FROM pragma_table_info(?1)', table);
      expect(
        info.map((column) => [
          column.name,
          column.type,
          column.notnull === 1,
          column.dflt_value,
          column.pk,
        ]),
        table,
      ).toEqual(
        Object.entries(columns).map(([name, spec]) => [
          name,
          spec.type,
          spec.notNull,
          spec.default,
          spec.pk,
        ]),
      );
    }
  });

  it('declares every key column NOT NULL', async () => {
    for (const table of Object.keys(LEDGER_TABLES)) {
      for (const key of (
        await rows<ColumnInfo>('SELECT * FROM pragma_table_info(?1)', table)
      ).filter((column) => column.pk > 0)) {
        expect(key.notnull, `${table}.${key.name}`).toBe(1);
      }
    }
  });

  it('declares foreign keys exactly where rows.ts does, each with its ON DELETE', async () => {
    for (const [table, columns] of Object.entries(LEDGER_TABLES)) {
      const keys = await rows<ForeignKeyInfo>('SELECT * FROM pragma_foreign_key_list(?1)', table);
      const declared = Object.entries(columns).flatMap(([name, spec]) =>
        spec.references === null
          ? []
          : [
              `${name} > ${spec.references.table}.${spec.references.column} ${spec.references.onDelete}`,
            ],
      );
      expect(
        keys.map((key) => `${key.from} > ${key.table}.${key.to} ${key.on_delete}`).sort(),
        table,
      ).toEqual(declared.sort());
    }
  });

  it('has exactly the secondary indexes that are declared', async () => {
    const indexes = await rows<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_' AND name <> 'd1_migrations' ORDER BY name",
    );
    expect(indexes.map((row) => row.name)).toEqual(Object.keys(LEDGER_INDEXES).sort());
    for (const [name, spec] of Object.entries(LEDGER_INDEXES)) {
      expect(
        (await rows<{ name: string }>('SELECT * FROM pragma_index_info(?1)', name)).map(
          (column) => column.name,
        ),
        name,
      ).toEqual(spec.columns);
      const listed = (
        await rows<{ name: string; partial: number }>(
          'SELECT * FROM pragma_index_list(?1)',
          spec.table,
        )
      ).find((index) => index.name === name);
      expect(listed?.partial === 1, name).toBe(spec.partial);
    }
  });

  it('records schema_version 1 in meta', async () => {
    expect(
      await env.LEDGER.prepare("SELECT value FROM meta WHERE key = 'schema_version'").first(
        'value',
      ),
    ).toBe('1');
  });

  it('enforces foreign keys and their ON DELETE rules', async () => {
    const passkey =
      "INSERT INTO passkeys (credential_id, account_id, public_key, alg, created_at) VALUES ('fk-c1', ?1, x'00', -7, 1)";
    await expect(env.LEDGER.prepare(passkey).bind('fk-nobody').run()).rejects.toThrow(
      /FOREIGN KEY/,
    );
    await env.LEDGER.batch([
      env.LEDGER.prepare(
        "INSERT INTO accounts (id, display_name, created_at, updated_at) VALUES ('fk-a1', 'Ana', 1, 1)",
      ),
      env.LEDGER.prepare(passkey).bind('fk-a1'),
      env.LEDGER.prepare(
        "INSERT INTO groups (id, kind, name, created_at, last_activity_at) VALUES ('fk-g1', 'group', 'Book club', 1, 1)",
      ),
      env.LEDGER.prepare(
        "INSERT INTO seats (group_id, id, name, account_id, last_seq, created_seq, created_op_id, created_at) VALUES ('fk-g1', 's000000001', 'Ana', 'fk-a1', 1, 1, 'op-1', 1)",
      ),
    ]);
    await env.LEDGER.prepare("DELETE FROM accounts WHERE id = 'fk-a1'").run();
    expect(await count("SELECT count(*) AS n FROM passkeys WHERE credential_id = 'fk-c1'")).toBe(0);
    expect(
      await env.LEDGER.prepare("SELECT account_id FROM seats WHERE group_id = 'fk-g1'").first(
        'account_id',
      ),
    ).toBeNull();
  });

  it('aborts the whole batch when the guard statement inserts 0 (spec 7.3, batch_guard)', async () => {
    await expect(
      env.LEDGER.batch([
        env.LEDGER.prepare("INSERT INTO meta (key, value) VALUES ('guard-probe', 'x')"),
        env.LEDGER.prepare('INSERT INTO batch_guard (ok) SELECT 0'),
      ]),
    ).rejects.toThrow(/CHECK/);
    expect(await count("SELECT count(*) AS n FROM meta WHERE key = 'guard-probe'")).toBe(0);
    expect(await count('SELECT count(*) AS n FROM batch_guard')).toBe(0);
  });
});
