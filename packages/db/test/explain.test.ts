import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { LEDGER_TABLES } from '../src/rows';
import { HOT_STATEMENTS, type HotStatement } from '../src/statements';
import { ACCESS_PATHS } from './access-paths';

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

describe('hot statements (spec 7.1, 12.4)', () => {
  it('names an access path for every hot statement', () => {
    expect(Object.keys(ACCESS_PATHS).sort()).toEqual(Object.keys(HOT_STATEMENTS).sort());
  });

  for (const [name, sql] of Object.entries(HOT_STATEMENTS)) {
    it(`reaches the rows of ${name} through a key or an index, never a scan of a table`, async () => {
      const details = await plan(sql);
      expect(details.filter((detail) => TABLES.has(/^SCAN (\w+)/.exec(detail)?.[1] ?? ''))).toEqual(
        [],
      );
      for (const path of ACCESS_PATHS[name as HotStatement]) expect(details).toContain(path);
    });
  }

  it('binds every set of ids as one JSON array, so no statement grows with its input (T4)', () => {
    for (const sql of Object.values(HOT_STATEMENTS)) {
      expect(sql).not.toMatch(/\bIN \(\?/);
      expect(placeholders(sql).length).toBeLessThanOrEqual(5);
    }
  });
});
