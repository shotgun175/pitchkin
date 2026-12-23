import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('local D1 (spec 7.1, 12.4)', () => {
  it('runs SQLite 3.38 or later, proven by two features that release added', async () => {
    // D1 refuses sqlite_version(), so the version shows through ->> and unixepoch(), both new in 3.38.0.
    const row = await env.LEDGER.prepare(
      `SELECT '{"a":[1,2]}' ->> '$.a[1]' AS second, unixepoch('2026-10-15') AS epoch`,
    ).first<{ second: number; epoch: number }>();
    expect(row).toEqual({ second: 2, epoch: 1_792_022_400 });
  });

  it('answers EXPLAIN QUERY PLAN, which the statement tests read', async () => {
    const plan = await env.LEDGER.prepare('EXPLAIN QUERY PLAN SELECT value FROM json_each(?1)')
      .bind('[1]')
      .all<{ detail: string }>();
    expect(plan.results.map((row) => row.detail)).toEqual([
      expect.stringMatching(/^SCAN json_each VIRTUAL TABLE/),
    ]);
  });
});
