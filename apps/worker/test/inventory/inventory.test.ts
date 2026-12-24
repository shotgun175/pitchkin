import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { describe, expect, it } from 'vitest';
import inventory from '../../../../inventory.json';
import { EVERY_TABLE } from '../helpers/db';

/** What every entry says: what the column is for, who sees it, how long it is kept and what deletes it. */
const TEXTS = ['purpose', 'seen_by', 'kept', 'deleted_by'];
/** Beside them, the names of the statements that delete the row or empty the column. */
const KEYS = [...TEXTS, 'statements'];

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
        JSON.stringify(Object.keys(entry).sort()) === JSON.stringify([...KEYS].sort()) &&
        TEXTS.every((key) => String(entry[key]).trim() !== '');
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

/** Every statement that a request or a job may run. */
const STATEMENTS = Object.entries<string>(HOT_STATEMENTS);

/** The statements that delete rows of a table; rows of guest_grants go with their device too. */
function deletionsOf(table: string): string[] {
  const from = new Set(table === 'guest_grants' ? [table, 'devices'] : [table]);
  return STATEMENTS.filter(([, sql]) =>
    [...sql.matchAll(/\bDELETE FROM (\w+)/g)].some(([, name = '']) => from.has(name)),
  ).map(([name]) => name);
}

/** The statements that empty a column for certain, or in one of their cases, which have no ELSE then. */
function clearingsOf(table: string, column: string): string[] {
  const empties = new RegExp(
    `[\\s,]${column} = (?:NULL|CASE (?:(?!\\bELSE\\b|\\bEND\\b)[^])*END\\b|CASE (?:(?!\\bEND\\b)[^])*ELSE NULL END)`,
  );
  return STATEMENTS.filter(([, sql]) => {
    const [, updated, inserted] =
      /\bUPDATE (\w+) SET\b|\bINSERT INTO (\w+)\b[^]*\bDO UPDATE SET\b/.exec(sql) ?? [];
    const [set = ''] = sql.slice(sql.search(/\bSET\b/)).split(/\nWHERE /);
    return (updated ?? inserted) === table && empties.test(set);
  }).map(([name]) => name);
}

describe('inventory.json', () => {
  it('names every statement that deletes the row or empties the column, and no other', () => {
    const [named, found] = [{}, {}] as [Record<string, string[]>, Record<string, string[]>];
    for (const [table, columns] of Object.entries<Inventory[string]>(inventory.ledger))
      for (const [column, { statements }] of Object.entries(columns)) {
        named[`${table}.${column}`] = [...(statements as string[])].sort();
        const all = [...deletionsOf(table), ...clearingsOf(table, column)];
        found[`${table}.${column}`] = [...new Set(all)].sort();
      }
    expect(named).toEqual(found);
    expect(found['devices.push_auth']).toHaveLength(10);
    expect(found['guest_grants.notify']).toEqual([
      ...['dropDevices', 'dropGrants', 'endGrants', 'upsertGrant'],
    ]);
  });

  it('says of what nothing deletes yet when that comes, or that nothing will', () => {
    for (const [table, columns] of Object.entries<Inventory[string]>(inventory.ledger))
      for (const [column, entry] of Object.entries(columns))
        if ((entry['statements'] as string[]).length === 0)
          expect(entry['deleted_by'], `${table}.${column}`).toMatch(/with piece [2-8]|^Nothing/);
  });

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
    const full = { ...Object.fromEntries(TEXTS.map((text) => [text, 'x'])), statements: [] };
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
