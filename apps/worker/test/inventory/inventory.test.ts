import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import inventory from '../../../../inventory.json';
import { EVERY_TABLE } from '../helpers/db';

/** What every entry says: what the column is for, who sees it, how long it is kept and what deletes it. */
const TEXTS = ['purpose', 'seen_by', 'kept', 'deleted_by'];

/** An inventory: tables, their columns, and the texts about each. */
type Inventory = Record<string, Record<string, Record<string, unknown>>>;

/** The columns of every table that the migrations made, by table. */
async function columnsOf(db: D1Database): Promise<Map<string, string[]>> {
  const { results } = await db
    .prepare(
      `SELECT t.name AS tbl, c.name AS col FROM sqlite_master t JOIN pragma_table_xinfo(t.name) c
WHERE t.type = 'table' AND t.name NOT LIKE 'sqlite_%' AND t.name NOT LIKE '_cf_%' AND t.name <> 'd1_migrations'
ORDER BY t.name, c.cid`,
    )
    .all<{ tbl: string; col: string }>();
  const tables = new Map<string, string[]>();
  for (const { tbl, col } of results) tables.set(tbl, [...(tables.get(tbl) ?? []), col]);
  return tables;
}

/** What is wrong with an inventory of a database. */
function problemsOf(columns: Map<string, string[]>, entries: Inventory): string[] {
  const stored = [...columns].flatMap(([table, names]) => names.map((name) => `${table}.${name}`));
  const told = Object.entries(entries).flatMap(([table, of]) =>
    Object.keys(of).map((name) => `${table}.${name}`),
  );
  const thin = Object.entries(entries).flatMap(([table, of]) =>
    Object.entries(of).flatMap(([name, entry]) => {
      const right =
        JSON.stringify(Object.keys(entry).sort()) === JSON.stringify([...TEXTS].sort()) &&
        Object.values(entry).every((text) => typeof text === 'string' && text.trim() !== '');
      return right ? [] : [`${table}.${name} needs four texts: ${TEXTS.join(', ')}`];
    }),
  );
  return [
    ...stored.filter((name) => !told.includes(name)).map((name) => `${name} has no entry`),
    ...told.filter((name) => !stored.includes(name)).map((name) => `${name} is no column`),
    ...Object.keys(entries).flatMap((t) => (columns.has(t) ? [] : [`${t} is no table`])),
    ...thin,
  ];
}

describe('inventory.json', () => {
  it('says of every column of the ledger what it is for, who sees it, and when it goes', async () => {
    const columns = await columnsOf(env.LEDGER);
    expect(columns.size).toBeGreaterThan(20);
    expect(problemsOf(columns, inventory.ledger)).toEqual([]);
  });

  it('is about the tables that the other tests read', async () => {
    const columns = await columnsOf(env.LEDGER);
    expect(EVERY_TABLE.map(([table]) => table).sort()).toEqual([...columns.keys()].sort());
  });

  it('says that a security alert keeps a copy of push subscriptions, and for how long', () => {
    const { purpose, kept } = inventory.ledger.jobs.payload;
    expect(purpose).toContain("a copy of the account's push subscriptions");
    expect(kept).toContain('until the alert is sent or fails for the fifth time, about 3 hours');
  });

  it('would find a column without an entry, an entry without a column, and one that is thin', () => {
    const full = Object.fromEntries(TEXTS.map((text) => [text, 'x']));
    const columns = new Map([
      ['a', ['id', 'name']],
      ['b', ['id']],
    ]);
    expect(problemsOf(columns, { a: { id: full, name: full }, b: { id: full } })).toEqual([]);
    expect(
      problemsOf(columns, {
        a: { id: { ...full, kept: ' ' }, gone: full },
        b: { id: { purpose: 'x' } },
        c: {},
      }),
    ).toEqual([
      'a.name has no entry',
      'a.gone is no column',
      'c is no table',
      'a.id needs four texts: purpose, seen_by, kept, deleted_by',
      'b.id needs four texts: purpose, seen_by, kept, deleted_by',
    ]);
  });
});
