import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { HOT_STATEMENTS } from '../src/statements';
import { addDevice, NOW, read, run, sql } from './ledger';

describe('the counters', () => {
  it('counts up to the cap, then answers no row and writes none', async () => {
    for (const n of [1, 2, 3])
      expect(await read('counterTake', 'join:g', 100, 200, 3)).toEqual([{ n }]);
    const refused = await run('counterTake', 'join:g', 100, 200, 3);
    expect(refused.results).toEqual([]);
    expect(refused.meta.changes).toBe(0);
    expect(refused.meta.rows_written).toBe(0);
    expect(await read('counterTake', 'join:g', 200, 300, 3)).toEqual([{ n: 1 }]);
    const wanted = [
      { b: 'join:g', w: 100 },
      { b: 'join:g', w: 200 },
      { b: 'join:other', w: 100 },
    ];
    expect(await read('countersRead', wanted)).toEqual([
      { bucket: 'join:g', window_start: 100, n: 3, expires_at: 200 },
      { bucket: 'join:g', window_start: 200, n: 1, expires_at: 300 },
    ]);
  });

  it('starts a watch, or makes one that runs last longer', async () => {
    await run('startCounters', ['watch:a', 'watch:b'], 500);
    await run('startCounters', ['watch:b'], 900);
    const watches = "SELECT * FROM counters WHERE bucket LIKE 'watch:%' ORDER BY bucket";
    expect((await sql(watches)).results).toEqual([
      { bucket: 'watch:a', window_start: 0, n: 1, expires_at: 500 },
      { bucket: 'watch:b', window_start: 0, n: 1, expires_at: 900 },
    ]);
  });

  it("starts a device's daily counts again on a new day", async () => {
    await addDevice('d');
    const counts = async (): Promise<unknown> =>
      (await sql('SELECT ops_day, ops_n, ops_bytes, rows_day, rows_n FROM devices')).results[0];
    await run('takeOps', 'd', '2026-10-15', 3, 1_000);
    await run('takeOps', 'd', '2026-10-15', 4, 234);
    await run('takeRows', 'd', '2026-10-15', 100);
    const day = {
      ops_day: '2026-10-15',
      ops_n: 7,
      ops_bytes: 1_234,
      rows_day: '2026-10-15',
      rows_n: 100,
    };
    expect(await counts()).toEqual(day);
    await run('takeOps', 'd', '2026-10-16', 2, 50);
    await run('takeRows', 'd', '2026-10-15', 50);
    expect(await counts()).toEqual({
      ...day,
      ops_day: '2026-10-16',
      ops_n: 2,
      ops_bytes: 50,
      rows_n: 150,
    });
  });

  it('adds up the usage of a day, or sets it', async () => {
    const usage = async (): Promise<unknown> =>
      (await sql('SELECT day, metric, value FROM usage_daily ORDER BY day, metric')).results;
    await run('usageUpsert', '2026-10-15', { ops: 2, requests: 5 });
    await run('usageUpsert', '2026-10-15', { requests: 7 });
    await run('usageUpsert', '2026-10-16', { requests: 1 });
    await run('usageSet', '2026-10-15', { ops: 9, queries: 1 });
    expect(await usage()).toEqual([
      { day: '2026-10-15', metric: 'ops', value: 9 },
      { day: '2026-10-15', metric: 'queries', value: 1 },
      { day: '2026-10-15', metric: 'requests', value: 12 },
      { day: '2026-10-16', metric: 'requests', value: 1 },
    ]);
  });

  it('deletes the oldest counts before a day, at most as many as it is told, and nothing else', async () => {
    await sql('DELETE FROM usage_daily');
    const left = async (): Promise<string[]> =>
      (
        await sql<{ id: string }>(
          "SELECT day || ' ' || metric AS id FROM usage_daily ORDER BY day, metric",
        )
      ).results.map(({ id }) => id);
    // Written with the newest first, so that the order is not that of the rows.
    for (const day of ['2026-10-03', '2026-10-02', '2026-10-01'])
      await run('usageUpsert', day, { ops: 1, joins: 2 });
    expect((await run('dropUsage', '2026-10-03', 3)).meta.changes).toBe(3);
    expect(await left()).toEqual(['2026-10-02 ops', '2026-10-03 joins', '2026-10-03 ops']);
    expect((await run('dropUsage', '2026-10-03', 3)).meta.changes).toBe(1);
    expect((await run('dropUsage', '2026-10-03', 3)).meta.changes).toBe(0);
    expect(await left()).toEqual(['2026-10-03 joins', '2026-10-03 ops']);
    // Local D1 goes by the key either way, so no plan and no count of rows shows that this is gone.
    expect(HOT_STATEMENTS.dropUsage).toContain('WHERE day < ?1 AND (day, metric) IN (');
  });

  it('keeps a device signed in', async () => {
    const times = async (): Promise<unknown> =>
      (await sql('SELECT last_seen_at, expires_at FROM devices')).results;
    /** Slides with the secret whose hash is one byte, and says how many rows changed. */
    const slide = async (hash: number, at: number): Promise<number> => {
      const statement = env.LEDGER.prepare(HOT_STATEMENTS.slide);
      const { meta } = await statement.bind('d', at, at + 1, new Uint8Array([hash])).run();
      return meta.changes;
    };
    expect(await slide(1, NOW + 1)).toBe(1);
    expect(await times()).toEqual([{ last_seen_at: NOW + 1, expires_at: NOW + 2 }]);
    // Not with a secret that was replaced, nor once the device is revoked.
    expect(await slide(2, NOW + 5)).toBe(0);
    await sql('UPDATE devices SET revoked_at = 1');
    expect(await slide(1, NOW + 5)).toBe(0);
    expect(await times()).toEqual([{ last_seen_at: NOW + 1, expires_at: NOW + 2 }]);
  });
});
