import { env } from 'cloudflare:workers';
import { HEAVY_KINDS, HOT_STATEMENTS } from '@pitchkin/db';
import { describe, expect, it } from 'vitest';
import { JOBS } from '../../src/jobs/registry';

/** The lists of kinds in some SQL, each with whether it leaves them out. */
const listsOf = (sql: string): [isLeftOut: boolean, kinds: string[]][] =>
  [...sql.matchAll(/\bkind (NOT )?IN \(([^)]*)\)/g)].map(([, not, list = '']) => [
    not !== undefined,
    [...list.matchAll(/'([^']*)'/g)].map(([, kind = '']) => kind),
  ]);

const HEAVY = [false, HEAVY_KINDS];
/** What is no alert either: those have an index of their own. */
const LIGHT = [true, ['alert', ...HEAVY_KINDS]];

describe('the kinds of jobs that are heavy', () => {
  it('are the same ones for the statements, for the indexes and for the jobs themselves', async () => {
    expect(listsOf(HOT_STATEMENTS.leaseJobs)).toEqual([LIGHT, HEAVY]);
    expect(listsOf(HOT_STATEMENTS.noteRun)).toEqual([LIGHT]);
    const { results } = await env.LEDGER.prepare(
      "SELECT name, sql FROM sqlite_master WHERE name IN ('jobs_heavy', 'jobs_light') ORDER BY name",
    ).all<{ name: string; sql: string }>();
    expect(results.map(({ name, sql }) => [name, listsOf(sql)])).toEqual([
      ['jobs_heavy', [HEAVY]],
      ['jobs_light', [LIGHT]],
    ]);
    expect([...JOBS.values()].some(({ heavy }) => heavy)).toBe(true);
    for (const { kind, heavy } of JOBS.values())
      expect((HEAVY_KINDS as readonly string[]).includes(kind), kind).toBe(heavy);
  });
});
