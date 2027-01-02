import { env } from 'cloudflare:workers';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { nextDaily, nextHourly, nextWeekly, seedJobs } from '../../src/jobs/seed';
import { HOUR, MINUTE, queue, runAt } from '../helpers/jobs';
import { emptyLedger, rowsOf } from '../helpers/signin';

const DAY = 24 * HOUR;
/** The Sunday after the Thursday that tests start on, at midnight. */
const SUNDAY = TEST_EPOCH + 3 * DAY;
const HOURLY = ['sweep:counters', 'sweep:alerts', 'analytics:hourly'];
const DAILY = ['sweep:devices', 'sweep:invites', 'sweep:retention'];
const WEEKLY = ['sweep:dormant', 'sweep:refold'];

beforeEach(emptyLedger);
afterEach(() => overrideDeps(null));

/** The seeded ids at a time. */
const idsAt = (now: number): string[] => seedJobs(now).map(({ id }) => id);
/** Jobs that all wait for later, so that a run only seeds. */
const seedOnly = async (now: number): Promise<unknown[]> => {
  await runAt(now, new Map());
  return rowsOf('jobs');
};

describe('what is seeded', () => {
  it('is what each hour, each day and each Sunday needs, from minute 5 to 9', () => {
    for (const start of [TEST_EPOCH, SUNDAY]) {
      const daily = start === SUNDAY ? [...DAILY, ...WEEKLY] : DAILY;
      expect(idsAt(start + 5 * MINUTE - 1)).toEqual([]);
      for (const at of [5 * MINUTE, 7 * MINUTE, 10 * MINUTE - 1])
        expect(idsAt(start + at).sort()).toEqual([...HOURLY, ...daily].sort());
      expect(idsAt(start + 10 * MINUTE)).toEqual([]);
      expect(idsAt(start + HOUR + 5 * MINUTE).sort()).toEqual([...HOURLY].sort());
    }
  });

  it('is due since minute 5, with the kind that the lease knows', () => {
    expect(seedJobs(TEST_EPOCH + 7 * MINUTE)).toContainEqual({
      id: 'analytics:hourly',
      kind: 'analytics',
      due_at: TEST_EPOCH + 5 * MINUTE,
    });
    for (const { id, kind } of seedJobs(SUNDAY + 5 * MINUTE))
      expect(kind).toBe(id.startsWith('sweep:') ? 'sweep' : 'analytics');
  });

  it('adds nothing that is there, and only what is missing', async () => {
    const all = [...HOURLY, ...DAILY];
    await queue(...all.map((id) => ({ id, kind: 'later', due_at: 9e12 })));
    const before = await rowsOf('jobs');
    expect(await seedOnly(TEST_EPOCH + 5 * MINUTE)).toEqual(before);
    await env.LEDGER.prepare("DELETE FROM jobs WHERE id = 'sweep:counters'").run();
    // Outside the minutes nothing is repaired.
    expect(await seedOnly(TEST_EPOCH + 10 * MINUTE)).toHaveLength(5);
    const { jobs, log } = await runAt(TEST_EPOCH + HOUR + 6 * MINUTE, new Map());
    expect(jobs).toEqual(['sweep']);
    expect(log.errors).toMatchObject([{ code: 'kind_unknown' }]);
  });

  it('asks the database for nothing more outside those minutes', async () => {
    await runAt(TEST_EPOCH + 30 * MINUTE);
    expect((await runAt(TEST_EPOCH + 30 * MINUTE)).q).toBe(3);
  });
});

describe('the next time of a seeded job', () => {
  it('is minute 5 of the next hour, day or Sunday', () => {
    const at = SUNDAY + 5 * MINUTE;
    expect(nextHourly(at)).toBe(at + HOUR);
    expect(nextDaily(at)).toBe(at + DAY);
    expect(nextWeekly(at)).toBe(at + 7 * DAY);
    expect(nextWeekly(at + 9 * HOUR)).toBe(at + 7 * DAY);
    expect(nextWeekly(TEST_EPOCH)).toBe(at);
  });

  it('skips no period when a job ends late', () => {
    // Work of the hour before that ends after midnight.
    expect(nextHourly(SUNDAY + 3 * MINUTE)).toBe(SUNDAY + 5 * MINUTE);
    expect(nextDaily(SUNDAY + 3 * MINUTE)).toBe(SUNDAY + 5 * MINUTE);
    expect(nextWeekly(SUNDAY + 3 * MINUTE)).toBe(SUNDAY + 5 * MINUTE);
  });
});
