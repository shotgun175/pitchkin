import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { LEDGER_TABLES } from '../src/rows';
import {
  HOT_STATEMENTS,
  SWEEP_STATEMENTS,
  type HotStatement,
  type SweepStatement,
} from '../src/statements';
import { ACCESS_PATHS, SWEEP_PATHS } from './access-paths';

const TABLES: ReadonlySet<string> = new Set(Object.keys(LEDGER_TABLES));

/** A placeholder for every numbered parameter; a one-item JSON array also stands in for a key. */
function placeholders(sql: string): string[] {
  const count = Math.max(
    0,
    ...[...sql.matchAll(/\?(\d+)/g)].map((match) => Number.parseInt(match[1] as string, 10)),
  );
  return Array.from({ length: count }, () => '["a"]');
}

/** EXPLAIN QUERY PLAN's detail lines for a statement, a covering index read as an index. */
async function plan(sql: string): Promise<string[]> {
  const rows = await env.LEDGER.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...placeholders(sql))
    .all<{ detail: string }>();
  return rows.results.map((row) => row.detail.replace('USING COVERING INDEX', 'USING INDEX'));
}

/** The names a statement gives to its lists and to its CTEs. */
function namesOf(sql: string): { lists: Set<string>; ctes: Set<string> } {
  const all = (pattern: RegExp): Set<string> =>
    new Set([...sql.matchAll(pattern)].map((match) => match[1] as string));
  return {
    lists: all(/\bjson_each\([^)]*\) AS (\w+)/g).add('json_each'),
    ctes: all(/(?:\bWITH(?: RECURSIVE)?|\),)\s+(\w+)(?: \([^)]*\))? AS\b/g),
  };
}

/**
 * The scans of a plan that read a table. SQLite prints an alias in place of its table, so the check
 * lists what a scan may be, not what it may not: a list, which SQLite calls a virtual table, a CTE of
 * the statement, a constant row, or a subquery, whose own reads have lines of their own.
 */
function tableScans(sql: string, details: string[]): string[] {
  const { lists, ctes } = namesOf(sql);
  return details.filter((detail) => {
    if (!detail.startsWith('SCAN ') || detail === 'SCAN CONSTANT ROW') return false;
    if (/^SCAN \(subquery-\d+\)$/.test(detail)) return false;
    const [, name = '', ...rest] = detail.split(' ');
    return rest.join(' ').startsWith('VIRTUAL TABLE') ? !lists.has(name) : !ctes.has(name);
  });
}

/** The names of a statement's lists and CTEs that also stand for a table, which hides its scans. */
function clashes(sql: string): string[] {
  const { lists, ctes } = namesOf(sql);
  const taken = [...sql.matchAll(/(?:\b(?:FROM|JOIN|UPDATE)|,)\s+(\w+)(?:\s+(?:AS\s+)?(\w+))?/g)]
    .filter((match) => TABLES.has(match[1] as string))
    .map((match) => match[2] ?? '');
  return [...TABLES, ...taken].filter((name) => lists.has(name) || ctes.has(name));
}

/**
 * The searches of a plan, in its order. One of a table that the statement does not name is a foreign
 * key check and is left out.
 */
function searches(sql: string, details: string[]): string[] {
  return details.filter((detail) => {
    const [verb, name] = detail.split(' ');
    return verb === 'SEARCH' && new RegExp(`\\b${name}\\b`).test(sql);
  });
}

describe('hot statements (spec 7.1, 12.4)', () => {
  it('names an access path for every hot statement', () => {
    expect(Object.keys(ACCESS_PATHS).sort()).toEqual(Object.keys(HOT_STATEMENTS).sort());
  });

  for (const [name, sql] of Object.entries(HOT_STATEMENTS)) {
    it(`reaches the rows of ${name} through a key or an index, never a scan of a table`, async () => {
      const details = await plan(sql);
      expect(tableScans(sql, details)).toEqual([]);
      expect(clashes(sql)).toEqual([]);
      expect(searches(sql, details)).toEqual(ACCESS_PATHS[name as HotStatement]);
    });
  }

  it('binds every set of ids as one JSON array, so no statement grows with its input (T4)', () => {
    for (const sql of Object.values(HOT_STATEMENTS)) {
      expect(sql).not.toMatch(/\bIN \(\?/);
      expect(placeholders(sql).length).toBeLessThanOrEqual(6);
    }
  });

  it('sees a scan of a table behind an alias, beside a list and beside a CTE', async () => {
    for (const sql of [
      'SELECT g.id FROM groups g',
      'SELECT g.id FROM json_each(?1) AS c JOIN groups g ON g.name = c.value',
      'WITH one (n) AS (SELECT 1) SELECT g.id FROM one JOIN groups g ON g.rev = one.n',
      'SELECT name FROM groups',
      'SELECT name FROM (SELECT name, row_number() OVER () AS n FROM groups LIMIT 5) WHERE n > 1',
    ])
      expect(tableScans(sql, await plan(sql)), sql).toHaveLength(1);
  });

  it('sees a scan that hides behind the name of a list or of a CTE', async () => {
    const list = 'SELECT 0 FROM json_each(?1) AS c WHERE (SELECT count(*) FROM seats c) > 0';
    expect(tableScans(list, await plan(list))).toHaveLength(1);
    expect(clashes(list)).toEqual(['c']);
    const cte = 'WITH one (n) AS (SELECT 1) SELECT one.id FROM groups AS one';
    expect(clashes(cte)).toEqual(['one']);
    expect(clashes('WITH ops (n) AS (SELECT 1) SELECT n FROM ops')).toEqual(['ops']);
  });

  it('leaves out the search of a foreign key check, and no other', async () => {
    const sql = HOT_STATEMENTS.insertGroups;
    const all = (await plan(sql)).filter((detail) => detail.startsWith('SEARCH '));
    expect(all.length).toBeGreaterThan(0);
    expect(searches(sql, all)).toEqual([]);
    const count = 'SELECT count(*) FROM ops o WHERE o.group_id = ?1';
    expect(searches(count, await plan(count))).toHaveLength(1);
  });

  it('pulls along the list of cursors and sorts nothing', async () => {
    const details = await plan(HOT_STATEMENTS.pull);
    const reads = details.filter((detail) => /^(?:SCAN|SEARCH) [^(]/.test(detail));
    expect(reads.map((detail) => detail.split(' ', 2).join(' '))).toEqual(['SCAN c', 'SEARCH o']);
    expect(details.join()).not.toContain('TEMP B-TREE');
  });

  it('pages entities and history in key order without sorting', async () => {
    for (const name of ['bootstrapPage', 'recentOps', 'historyPage', 'accountEvents'] as const)
      expect((await plan(HOT_STATEMENTS[name])).join(), name).not.toContain('TEMP B-TREE');
  });
});

describe('statements that page a whole table', () => {
  it('names an access path for each of them, none of which is a hot one', () => {
    expect(Object.keys(SWEEP_PATHS).sort()).toEqual(Object.keys(SWEEP_STATEMENTS).sort());
    expect(Object.keys(SWEEP_STATEMENTS).filter((name) => name in HOT_STATEMENTS)).toEqual([]);
  });

  for (const [name, sql] of Object.entries(SWEEP_STATEMENTS)) {
    it(`goes through ${name} by the primary key, a page of at most 1,000 rows at a time`, async () => {
      const details = await plan(sql);
      expect(tableScans(sql, details)).toEqual([]);
      expect(clashes(sql)).toEqual([]);
      expect(details.join()).not.toContain('TEMP B-TREE');
      expect(searches(sql, details)).toEqual(SWEEP_PATHS[name as SweepStatement]);
      const limits = [...sql.matchAll(/LIMIT (?:min\()?(\d+)/g)].map(([, n]) => Number(n));
      expect(limits.length).toBeGreaterThan(0);
      expect(Math.max(...limits)).toBeLessThanOrEqual(1_000);
    });
  }
});
