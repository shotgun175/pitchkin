import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

/** The schema as SQLite keeps it: each object's type, name, table and SQL text. */
async function schema(): Promise<unknown[]> {
  const query =
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE substr(name, 1, 4) <> '_cf_' ORDER BY type, name";
  return (await env.LEDGER.prepare(query).all()).results;
}

describe('ledger migrations (spec 10.10, 12.4)', () => {
  it('applies every migration from empty in each test file', async () => {
    const applied = await env.LEDGER.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{
      name: string;
    }>();
    expect(applied.results.map((row) => row.name)).toEqual(
      env.LEDGER_MIGRATIONS.map((migration) => migration.name),
    );
    expect(env.LEDGER_MIGRATIONS.map((migration) => migration.name)).toEqual(['0001_ledger.sql']);
  });

  it('runs every statement of every migration a second time without an error or a change (Review Focus 3)', async () => {
    const before = await schema();
    for (const migration of env.LEDGER_MIGRATIONS) {
      for (const query of migration.queries) await env.LEDGER.prepare(query).run();
    }
    expect(await schema()).toEqual(before);
    const version = await env.LEDGER.prepare(
      "SELECT value FROM meta WHERE key = 'schema_version'",
    ).first('value');
    expect(version).toBe(String(env.LEDGER_MIGRATIONS.length));
  });
});
