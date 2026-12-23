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

/** The ids a lease takes, sorted. */
const lease = async (at: number): Promise<string[]> =>
  (await read<Leased>('leaseJobs', at)).map((job) => job.id).sort();

describe('the lease of due jobs', () => {
  beforeEach(async () => {
    await sql('DELETE FROM jobs');
  });

  it('takes 7 light jobs and 1 heavy one, then the rest, and leaves attempts alone', async () => {
    await run('upsertJobs', [...jobs('sweep', 10), ...jobs('bulk', 3)]);
    await sql('UPDATE jobs SET attempts = 2');
    const first = await read<Leased>('leaseJobs', NOW);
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
    const stored = { ...job, attempts: 0, locked_until: null, last_error: null };
    expect((await sql('SELECT * FROM jobs')).results).toEqual([stored]);
    expect(await read('leaseJobs', NOW)).toEqual([
      {
        id: 'notify:g',
        kind: 'notify',
        group_id: 'g',
        ref_id: 'r',
        payload: '{"x":1}',
        attempts: 0,
        locked_until: NOW + 120_000,
      },
    ]);
  });

  it('takes the kinds in their priority, and no job that is not due', async () => {
    const late = { ...jobs('notify', 1)[0], id: 'notify:late', due_at: NOW + 1 };
    const kinds = ['analytics', 'sweep', 'fx', 'owner_alert', 'recur', 'remind', 'notify'];
    await run('upsertJobs', [...kinds.flatMap((kind) => jobs(kind, 2)), late]);
    expect(await lease(NOW)).toEqual([
      'notify:0',
      'notify:1',
      'owner_alert:0',
      'recur:0',
      'recur:1',
      'remind:0',
      'remind:1',
    ]);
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
    const mine = (await read<Leased>('leaseJobs', NOW)).map(({ id, locked_until: l }) => ({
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
});
