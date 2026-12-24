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

const before = new Map<string, string[] | null>();
beforeAll(async () => {
  for (const [name, sql] of STATEMENTS) before.set(name, await columnsOf(sql));
  for (const table of Object.keys(LEDGER_TABLES))
    await env.LEDGER.prepare(`ALTER TABLE ${table} ADD COLUMN added TEXT NULL`).run();
});

describe('a column that a later migration adds to every table', () => {
  it.each(STATEMENTS)('leaves %s as it is', async (name, sql) => {
    await bound(`EXPLAIN ${sql}`).all();
    expect(await columnsOf(sql)).toEqual(before.get(name));
  });

  it('is there, and most statements do read', async () => {
    expect(await columnsOf('SELECT * FROM ops')).toContain('added');
    expect([...before.values()].filter((names) => names !== null).length).toBeGreaterThan(60);
  });
});
