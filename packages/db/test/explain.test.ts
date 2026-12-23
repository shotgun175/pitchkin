import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { HOT_STATEMENTS, type HotStatement } from '../src/statements';
import { ACCESS_PATHS } from './access-paths';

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

/**
 * The scans of a plan that read a table. SQLite prints an alias in place of its table, so the check
 * lists what a scan may name, not what it may not: json_each or its alias, a CTE of the statement,
 * or a constant row.
 */
function tableScans(sql: string, details: string[]): string[] {
  const lists = [...sql.matchAll(/\bjson_each\(\?\d+\) AS (\w+)/g)];
  const ctes = [...sql.matchAll(/(?:\bWITH(?: RECURSIVE)?|\),)\s+(\w+)(?: \([^)]*\))? AS\b/g)];
  const allowed = new Set(['json_each', ...[...lists, ...ctes].map((match) => match[1])]);
  return details.filter((detail) => {
    if (!detail.startsWith('SCAN ') || detail === 'SCAN CONSTANT ROW') return false;
    return !allowed.has(detail.split(' ')[1]);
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
      for (const path of ACCESS_PATHS[name as HotStatement]) expect(details).toContain(path);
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
    ])
      expect(tableScans(sql, await plan(sql)), sql).toHaveLength(1);
  });

  it('pulls along the list of cursors and sorts nothing', async () => {
    const details = await plan(HOT_STATEMENTS.pull);
    expect(details[0]).toMatch(/^SCAN c /);
    expect(details.join()).not.toContain('TEMP B-TREE');
  });

  it('pages entities and history in key order without sorting', async () => {
    for (const name of ['bootstrapPage', 'recentOps', 'historyPage', 'accountEvents'] as const)
      expect((await plan(HOT_STATEMENTS[name])).join(), name).not.toContain('TEMP B-TREE');
  });
});
