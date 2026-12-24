import { beforeEach, describe, expect, it } from 'vitest';
import { NOW, read, run, sql } from './ledger';

type Leased = { id: string; kind: string; attempts: number; locked_until: number };

/** Jobs due a while ago, in the order they fell due. */
const jobs = (kind: string, n: number): object[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${kind}:${i}`,
    kind,
    due_at: NOW - 1_000 + i,
    group_id: null,
    ref_id: null,
    payload: null,
    created_at: NOW,
  }));

/** What a run leases: it picks the accounts with alerts first. */
async function leased<T = Leased>(at: number): Promise<T[]> {
  await run('alertWalk');
  return read<T>('leaseJobs', at);
}

/** The ids a lease takes, sorted. */
const lease = async (at: number): Promise<string[]> =>
  (await leased(at)).map((job) => job.id).sort();

/** The accounts that the last lease looked at. */
async function walked(): Promise<string[]> {
  const { results } = await sql<{ value: string }>(
    "SELECT value FROM meta WHERE key = 'alert_walk'",
  );
  return JSON.parse(results[0]?.value ?? '[]') as string[];
}

/** The row that a run leaves. */
async function note(): Promise<{ at: number; since: number | null; open: number }> {
  const { results } = await sql<{ value: string }>("SELECT value FROM meta WHERE key = 'last_run'");
  return JSON.parse(results[0]?.value ?? 'null') as Awaited<ReturnType<typeof note>>;
}

/** Since when the job waits that waits longest, as a run leaves it that finds the accounts first. */
async function waitsSince(at: number): Promise<number | null> {
  await run('alertWalk');
  await run('noteRun', at);
  return (await note()).since;
}

describe('the lease of due jobs', () => {
  beforeEach(async () => {
    await sql('DELETE FROM jobs');
    await sql("DELETE FROM meta WHERE key IN ('alert_walk', 'last_run')");
  });

  it('takes 7 light jobs and 1 heavy one, then the rest, and leaves attempts alone', async () => {
    await run('upsertJobs', [...jobs('sweep', 10), ...jobs('bulk', 3)]);
    await sql('UPDATE jobs SET attempts = 2');
    const first = await leased(NOW);
    expect(first.map((job) => job.id).sort()).toEqual(
      ['bulk:0', 0, 1, 2, 3, 4, 5, 6].map((n) => (typeof n === 'number' ? `sweep:${n}` : n)),
    );
    expect(first.every((job) => job.attempts === 2)).toBe(true);
    expect(await lease(NOW)).toEqual(['bulk:1', 'sweep:7', 'sweep:8', 'sweep:9']);
    expect(await lease(NOW)).toEqual(['bulk:2']);
    expect((await sql('SELECT id FROM jobs WHERE attempts <> 2')).results).toEqual([]);
  });

  it('takes each heavy kind as heavy, one a run, and the oldest first', async () => {
    const heavy = ['purge_group', 'purge_account', 'bulk', 'filepurge'];
    await run(
      'upsertJobs',
      heavy.map((kind, i) => ({ ...jobs(kind, 1)[0], due_at: NOW - 10 + i })),
    );
    for (const kind of heavy) expect(await lease(NOW)).toEqual([`${kind}:0`]);
    expect(await lease(NOW)).toEqual([]);
  });

  it('gives the whole job to the run that leased it', async () => {
    const job = {
      id: 'notify:g',
      kind: 'notify',
      due_at: NOW,
      group_id: 'g',
      ref_id: 'r',
      payload: '{"x":1}',
      created_at: NOW - 5,
    };
    await run('upsertJobs', [job]);
    const stored = { ...job, attempts: 0, locked_until: null, last_error: null, rank: 2 };
    expect((await sql('SELECT * FROM jobs')).results).toEqual([stored]);
    expect(await leased(NOW)).toEqual([
      {
        id: 'notify:g',
        kind: 'notify',
        group_id: 'g',
        ref_id: 'r',
        payload: '{"x":1}',
        due_at: NOW,
        attempts: 0,
        locked_until: NOW + 120_000,
        rank: 2,
        turn_at: null,
      },
    ]);
  });

  it('takes the kinds in their priority, and no job that is not due', async () => {
    const late = { ...jobs('alert', 1)[0], id: 'alert:late', ref_id: 'late', due_at: NOW + 1 };
    const kinds = ['sweep', 'fx', 'recur', 'remind', 'notify', 'owner_alert', 'alert'];
    const due = kinds.flatMap((kind) => jobs(kind, 2));
    const own = due.map((job) => ({ ...job, ref_id: (job as { id: string }).id }));
    await run('upsertJobs', [...own, late]);
    const first = ['alert:0', 'alert:1', 'notify:0', 'notify:1', 'owner_alert:0', 'owner_alert:1'];
    expect(await lease(NOW)).toEqual([...first, 'remind:0']);
    const second = ['fx:0', 'fx:1', 'recur:0', 'recur:1', 'remind:1', 'sweep:0', 'sweep:1'];
    expect(await lease(NOW)).toEqual(second);
  });

  /** Alerts of an account, the oldest of which is due since a time. */
  const alertsOf = (ref: string, n: number, age: number): object[] =>
    jobs('alert', n).map((job, i) => ({
      ...job,
      id: `alert:${ref}:${i}`,
      ref_id: ref,
      due_at: NOW - age + i,
    }));

  it('takes the oldest alert of each account, 5 at most, and leaves room for other kinds', async () => {
    const late = { ...jobs('alert', 1)[0], id: 'alert:c:late', ref_id: 'c', due_at: NOW + 1 };
    await run('upsertJobs', [...alertsOf('a', 20, 900), ...alertsOf('b', 2, 90)]);
    await run('upsertJobs', [...alertsOf('c', 1, 9), late, ...jobs('sweep', 9)]);
    const few = await lease(NOW);
    expect(few.filter((id) => id.startsWith('alert:'))).toEqual([
      'alert:a:0',
      'alert:b:0',
      'alert:c:0',
    ]);
    expect(few).toHaveLength(7);
    await sql('UPDATE jobs SET locked_until = NULL');
    for (const ref of ['d', 'e', 'f']) await run('upsertJobs', alertsOf(ref, 1, 5));
    const many = await lease(NOW);
    expect(many.filter((id) => id.startsWith('alert:'))).toHaveLength(5);
    expect(many.filter((id) => id.startsWith('sweep:'))).toHaveLength(2);
  });

  it('puts accounts that had their turn behind those that wait since', async () => {
    const refs = ['a', 'b', 'c', 'd', 'e', 'f'];
    await sql(
      `INSERT INTO accounts (id, display_name, created_at, updated_at)
SELECT value, 'x', 1, 1 FROM json_each('["a","b","c","d","e","f"]')`,
    );
    for (const ref of refs) await run('upsertJobs', alertsOf(ref, 9, ref === 'f' ? 5 : 900));
    expect(await lease(NOW)).toEqual(refs.slice(0, 5).map((ref) => `alert:${ref}:0`));
    await run('alertTurns', refs.slice(0, 5), NOW + 1);
    const next = await leased<Leased & { turn_at: number | null }>(NOW + 5);
    expect(next.find(({ id }) => id === 'alert:f:0')).toMatchObject({ turn_at: null });
    expect(next).toHaveLength(5);
    expect(next.filter(({ turn_at }) => turn_at === NOW + 1)).toHaveLength(4);
    await sql("DELETE FROM accounts WHERE id IN ('a', 'b', 'c', 'd', 'e', 'f')");
  });

  it('looks at 100 accounts, and the next time at those behind them and around', async () => {
    const refs = Array.from({ length: 250 }, (_, i) => `x${1_000 + i}`);
    await run(
      'upsertJobs',
      refs.flatMap((ref) => alertsOf(ref, 2, 900)),
    );
    // One without a due alert is looked at too, so that it costs no more than one that has some.
    await sql("UPDATE jobs SET due_at = ?1 WHERE ref_id = 'x1003'", NOW + 1);
    for (const [from, to] of [
      [0, 100],
      [100, 200],
      [200, 300],
      [50, 150],
    ] as const) {
      await run('alertWalk');
      expect(await walked()).toEqual([...refs, ...refs].slice(from, to));
    }
    // It goes on behind an account that has no alert any more.
    await sql("DELETE FROM jobs WHERE ref_id IN ('x1149', 'x1150')");
    await run('alertWalk');
    expect((await walked()).slice(0, 2)).toEqual(['x1151', 'x1152']);
  });

  it('writes the accounts only when they change', async () => {
    const written = async (): Promise<number> => (await run('alertWalk')).meta.rows_written;
    await run('upsertJobs', jobs('sweep', 3));
    expect(await written()).toBe(0);
    await run('upsertJobs', [...alertsOf('a', 3, 9), ...alertsOf('b', 1, 9)]);
    expect(await written()).toBeGreaterThan(0);
    expect(await written()).toBe(0);
    await run('upsertJobs', alertsOf('0', 1, 9));
    expect(await written()).toBeGreaterThan(0);
    expect(await walked()).toEqual(['0', 'a', 'b']);
  });

  it('takes the alert of an account with copied addresses first, then those not tried yet', async () => {
    await run('upsertJobs', alertsOf('a', 5, 900));
    for (const [i, rank] of [3, 2, 0, 1, 0].entries())
      await sql('UPDATE jobs SET rank = ?2 WHERE id = ?1', `alert:a:${i}`, rank);
    // One that waits for later holds up nothing, whatever its rank.
    await sql("UPDATE jobs SET due_at = ?1 WHERE id = 'alert:a:4'", NOW + 1);
    const taken: string[] = [];
    for (let i = 0; i < 4; i += 1) taken.push(...(await lease(NOW)));
    expect(taken).toEqual([2, 3, 1, 0].map((n) => `alert:a:${n}`));
  });

  it('takes alerts that were tried last, but for the one that waits longest', async () => {
    const tried = Array.from({ length: 9 }, (_, i) => `t${i}`);
    for (const [i, ref] of tried.entries()) await run('upsertJobs', alertsOf(ref, 1, 9_000 - i));
    await sql('UPDATE jobs SET rank = 3');
    for (const ref of ['a', 'b', 'c', 'd', 'e']) await run('upsertJobs', alertsOf(ref, 1, 5));
    expect(await lease(NOW)).toEqual(['a', 'b', 'c', 'd', 't0'].map((ref) => `alert:${ref}:0`));
    expect(await lease(NOW)).toEqual(['e', 't1', 't2', 't3', 't4'].map((ref) => `alert:${ref}:0`));
  });

  it('takes the oldest of the other kinds, however many are due', async () => {
    await run('upsertJobs', jobs('sweep', 150).reverse());
    expect(await lease(NOW)).toEqual([0, 1, 2, 3, 4, 5, 6].map((n) => `sweep:${n}`));
  });

  it('counts an alert as waiting since the last turn of its account, and none that was tried', async () => {
    await sql(
      `INSERT INTO accounts (id, display_name, alerted_at, created_at, updated_at) VALUES ('a', 'x', ?1, 1, 1)`,
      NOW - 40,
    );
    await run('upsertJobs', [...alertsOf('a', 3, 900), ...alertsOf('b', 1, 700)]);
    await sql("UPDATE jobs SET rank = 3 WHERE ref_id = 'b'");
    expect(await waitsSince(NOW)).toBe(NOW - 40);
    await sql("UPDATE jobs SET rank = 0 WHERE ref_id = 'b'");
    expect(await waitsSince(NOW)).toBe(NOW - 700);
    await sql("DELETE FROM accounts WHERE id = 'a'");
  });

  it('reads a few rows for each account with alerts, however many each has', async () => {
    const cost = async (accounts: number, each: number): Promise<number> => {
      await sql('DELETE FROM jobs');
      for (let i = 0; i < accounts; i += 1)
        await run('upsertJobs', alertsOf(`x${1_000 + i}`, each, 9_000));
      const { meta: walk } = await run('alertWalk');
      const { meta } = await run('leaseJobs', NOW);
      return walk.rows_read + meta.rows_read;
    };
    // The first time also makes the row that lists the accounts.
    await cost(1, 1);
    const one = await cost(1, 1);
    expect(await cost(1, 1_000)).toBe(one);
    // More than 100 differ by a few rows, by where the walk begins.
    for (const each of [1, 4]) expect(await cost(150, each)).toBeLessThan(1_300);
    expect(await waitsSince(NOW)).toBe(NOW - 9_000);
    // The note at the end of the run looks at the same accounts.
    const noted: number[] = [];
    for (const [accounts, each] of [
      [0, 0],
      [1, 1],
      [1, 1_000],
      [150, 4],
    ] as const) {
      await cost(accounts, each);
      noted.push((await run('noteRun', NOW)).meta.rows_read);
    }
    // With no alert left it does not go through the list of before.
    expect(noted).toEqual([6, 9, 9, 306]);
  });

  it('reads no more rows for a thousand purges that are due', async () => {
    const reads: number[] = [];
    for (const n of [1, 1_000]) {
      await sql('DELETE FROM jobs');
      await run('upsertJobs', [...jobs('purge_group', n), ...jobs('sweep', 3)]);
      const { meta, results } = await run('leaseJobs', NOW);
      expect(results).toHaveLength(4);
      reads.push(meta.rows_read);
    }
    expect(reads[1]).toBe(reads[0]);
    expect(reads[0]).toBeLessThan(60);
  });

  it('knows how long a light job has waited, and leaves out the heavy ones', async () => {
    await run('upsertJobs', [...jobs('purge_group', 3), { ...jobs('fx', 1)[0], due_at: NOW - 7 }]);
    expect(await waitsSince(NOW)).toBe(NOW - 7);
    expect(await waitsSince(NOW - 8)).toBeNull();
  });

  it('leaves a note that changes with what it says, and else before it is 5 minutes old', async () => {
    const written = async (at: number): Promise<number> =>
      (await run('noteRun', at)).meta.rows_written;
    expect(await written(NOW)).toBeGreaterThan(0);
    expect(await note()).toEqual({ at: NOW, since: null, open: 0 });
    expect(await written(NOW + 269_999)).toBe(0);
    expect(await written(NOW + 270_000)).toBe(1);
    expect(await note()).toEqual({ at: NOW + 270_000, since: null, open: 0 });
    await run('upsertJobs', jobs('sweep', 1));
    expect(await written(NOW + 270_001)).toBe(1);
    expect(await written(NOW + 270_002)).toBe(0);
    expect(await note()).toEqual({ at: NOW + 270_001, since: NOW - 1_000, open: 0 });
    // An alert to the owner is open until its payload says how it ended; other jobs are none.
    const alert = { ...jobs('owner_alert', 1)[0], id: 'owner_alert:csp:1', payload: '{"m":"csp"}' };
    await run('upsertJobs', [alert, { ...alert, id: 'owner_alerts' }]);
    expect(await written(NOW + 270_003)).toBe(1);
    expect(await note()).toMatchObject({ at: NOW + 270_003, open: 1 });
    await sql(`UPDATE jobs SET payload = '{"s":"sent"}' WHERE id = 'owner_alert:csp:1'`);
    expect(await written(NOW + 270_004)).toBe(1);
    expect(await note()).toMatchObject({ open: 0 });
  });

  it('counts the oldest alert of an account that is due, and none that is due later', async () => {
    await run('upsertJobs', alertsOf('a', 3, 900));
    await sql("UPDATE jobs SET rank = 2 WHERE id = 'alert:a:0'");
    expect(await waitsSince(NOW)).toBe(NOW - 900);
    await sql("UPDATE jobs SET due_at = ?1 WHERE id = 'alert:a:0'", NOW + 1);
    await sql("UPDATE jobs SET due_at = ?1 WHERE id <> 'alert:a:0'", NOW - 3);
    expect(await waitsSince(NOW)).toBe(NOW - 3);
    await sql('UPDATE jobs SET due_at = ?1', NOW + 1);
    expect(await waitsSince(NOW)).toBeNull();
  });

  it('takes a job again once its lease of 2 minutes is over', async () => {
    await run('upsertJobs', jobs('notify', 1));
    expect(await lease(NOW)).toEqual(['notify:0']);
    expect(await lease(NOW + 120_000)).toEqual([]);
    expect(await lease(NOW + 120_001)).toEqual(['notify:0']);
  });

  it('gives a lease back, and deletes a finished job', async () => {
    await run('upsertJobs', jobs('notify', 3));
    await sql('UPDATE jobs SET attempts = 2');
    await lease(NOW);
    await run('releaseJobs', [{ id: 'notify:1', l: NOW + 120_000 }]);
    await run('finishJobs', [{ id: 'notify:2', l: NOW + 120_000 }]);
    expect((await sql('SELECT id FROM jobs WHERE attempts <> 2')).results).toEqual([]);
    expect(await lease(NOW)).toEqual(['notify:1']);
    expect((await sql('SELECT id FROM jobs ORDER BY id')).results).toEqual([
      { id: 'notify:0' },
      { id: 'notify:1' },
    ]);
  });

  it('leaves a job alone that another run leased since, or that a write put back', async () => {
    await run('upsertJobs', jobs('notify', 4));
    const mine = (await leased(NOW)).map(({ id, locked_until: l }) => ({
      id,
      l,
    }));
    expect(mine).toHaveLength(4);
    // Two leases run out and go to another run; two jobs are canceled and queued anew.
    await run('deleteJobs', ['notify:2', 'notify:3']);
    const later = NOW + 120_001;
    expect(await lease(later)).toEqual(['notify:0', 'notify:1']);
    await run('upsertJobs', jobs('notify', 4).slice(2));
    const before = (await sql('SELECT * FROM jobs ORDER BY id')).results;
    expect(before).toHaveLength(4);
    await run('releaseJobs', [mine[0], mine[2], { id: 'notify:3', l: null }]);
    await run('finishJobs', [mine[1], mine[3], { id: 'notify:2', l: null }, { id: 'notify:0' }]);
    expect((await sql('SELECT * FROM jobs ORDER BY id')).results).toEqual(before);
  });

  it('keeps a job that already waits as it is', async () => {
    await run('upsertJobs', jobs('notify', 1));
    await run('upsertJobs', [{ ...jobs('notify', 1)[0], due_at: 5 }]);
    expect((await sql('SELECT due_at FROM jobs')).results).toEqual([{ due_at: NOW - 1_000 }]);
    await run('deleteJobs', ['notify:0']);
    expect((await sql('SELECT id FROM jobs')).results).toEqual([]);
  });

  it('runs a job again that a write queued while a run had it', async () => {
    const [job] = jobs('purge_group', 1);
    await run('upsertJobs', [job]);
    await lease(NOW);
    await run('upsertJobs', [{ ...job, due_at: NOW + 5, payload: '{"new":1}' }]);
    // The first run ends: its lease is no longer the job's.
    const mine = { id: 'purge_group:0', l: NOW + 120_000 };
    await run('finishJobs', [mine]);
    await run('releaseJobs', [mine]);
    await run('repeatJob', mine.id, mine.l, NOW + 9, null, 0);
    await run('retryJob', mine.id, mine.l, NOW + 9, 'db_other');
    const { results } = await sql('SELECT * FROM jobs');
    expect(results).toEqual([
      expect.objectContaining({ due_at: NOW + 5, payload: '{"new":1}', locked_until: null }),
    ]);
    expect(results).toMatchObject([{ attempts: 0, last_error: null }]);
    expect(await lease(NOW + 5)).toEqual(['purge_group:0']);
  });

  it('repeats a job from its first try, and counts a failed one', async () => {
    await run('upsertJobs', jobs('sweep', 2));
    await sql("UPDATE jobs SET attempts = 3, last_error = 'db_other', payload = '{}'");
    await lease(NOW);
    await run('repeatJob', 'sweep:0', NOW + 120_000, NOW + 7, '{"at":1}', 1);
    await run('retryJob', 'sweep:1', NOW + 120_000, NOW + 8, 'job_threw');
    expect((await sql('SELECT * FROM jobs ORDER BY id')).results).toMatchObject([
      {
        due_at: NOW + 7,
        payload: '{"at":1}',
        attempts: 0,
        last_error: null,
        locked_until: null,
        rank: 3,
      },
      {
        due_at: NOW + 8,
        payload: '{}',
        attempts: 4,
        last_error: 'job_threw',
        locked_until: null,
        rank: 2,
      },
    ]);
  });

  it('refuses the writes of a run whose lease is over', async () => {
    await run('upsertJobs', jobs('sweep', 1));
    await lease(NOW);
    await run('guardLease', 'sweep:0', NOW + 120_000);
    await expect(run('guardLease', 'sweep:0', NOW + 120_001)).rejects.toThrow();
    await expect(run('guardLease', 'sweep:1', NOW + 120_000)).rejects.toThrow();
  });

  it('adds a job unless there is one, even one that a run has', async () => {
    await run('upsertJobs', jobs('sweep', 1));
    await lease(NOW);
    const before = (await sql('SELECT * FROM jobs')).results;
    const job = { id: 'sweep:0', kind: 'sweep', due_at: 1, payload: null, created_at: NOW };
    const { meta } = await run('insertJobs', [job]);
    expect(meta.rows_written).toBe(0);
    expect((await sql('SELECT * FROM jobs')).results).toEqual(before);
    await run('insertJobs', [{ ...job, id: 'sweep:1' }]);
    expect(await lease(NOW)).toEqual(['sweep:1']);
  });
});
