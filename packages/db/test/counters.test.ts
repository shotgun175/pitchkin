import { describe, expect, it } from 'vitest';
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
      { bucket: 'join:g', window_start: 100, n: 3 },
      { bucket: 'join:g', window_start: 200, n: 1 },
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
      (await sql('SELECT ops_day, ops_n, rows_day, rows_n FROM devices')).results[0];
    await run('takeOps', 'd', '2026-10-15', 3);
    await run('takeOps', 'd', '2026-10-15', 4);
    await run('takeRows', 'd', '2026-10-15', 100);
    const day = { ops_day: '2026-10-15', ops_n: 7, rows_day: '2026-10-15', rows_n: 100 };
    expect(await counts()).toEqual(day);
    await run('takeOps', 'd', '2026-10-16', 2);
    await run('takeRows', 'd', '2026-10-15', 50);
    expect(await counts()).toEqual({ ...day, ops_day: '2026-10-16', ops_n: 2, rows_n: 150 });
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

  it('keeps a device signed in', async () => {
    await run('slide', 'd', NOW + 1, NOW + 2);
    expect((await sql('SELECT last_seen_at, expires_at FROM devices')).results).toEqual([
      { last_seen_at: NOW + 1, expires_at: NOW + 2 },
    ]);
  });
});
