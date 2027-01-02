import { afterEach, describe, expect, inject, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { playDay, tableOf, type Cost, type DaySize } from './day';

afterEach(() => overrideDeps(null));

/** What later parts of the app add; none of it is there yet. */
const LATER = { notifyJobs: 0, receipts: 0, recurringPosts: 0 };

/** The rows that D1's Free plan gives everybody together in a day. */
const FREE = { read: 5_000_000, written: 100_000 };

/**
 * A day: its size, how many percent of the free day it may take at most, and its limits, which are what
 * was measured and a quarter. A limit that has to rise above its share is a finding about the server and
 * never a reason to change the day.
 */
type Day = { size: DaySize; share: number; read: number; written: number };

const DAYS: Record<string, Day> = {
  'a tenth of the day of 30 people': {
    size: {
      people: 3,
      groups: 1,
      things: 100,
      syncs: 60,
      changes: 6,
      newPhones: 1,
      signIns: 1,
      minutes: 144,
      ...LATER,
    },
    share: 5,
    read: 17_163,
    written: 802,
  },
  'the day of 30 people': {
    size: {
      people: 30,
      groups: 10,
      things: 1_000,
      syncs: 600,
      changes: 60,
      newPhones: 1,
      signIns: 10,
      minutes: 1_440,
      ...LATER,
    },
    share: 5,
    read: 157_347,
    written: 4_877,
  },
  'the day of 300 people': {
    size: {
      people: 300,
      groups: 100,
      things: 1_000,
      syncs: 6_000,
      changes: 600,
      newPhones: 10,
      signIns: 100,
      minutes: 1_440,
      ...LATER,
    },
    share: 30,
    read: 346_388,
    written: 11_229,
  },
};

const isFull = inject('costFull') === 1;

describe('what a day costs', () => {
  for (const [name, { size, read, written }] of Object.entries(DAYS))
    it.skipIf(!isFull && size.minutes === 1_440)(
      `is within its limits for ${name}`,
      async () => {
        const day = await playDay(size);
        const { total, by, statements, changes, results } = day;
        const report = `${name}\n${tableOf(by)}\n\n${tableOf(statements)}`;
        const timesOf = (what: string): number =>
          Object.entries(by)
            .filter(([key]) => key.startsWith(what))
            .reduce((n, [, cost]) => n + cost.n, 0);

        // The day happened: all of it was asked for, answered and stored.
        expect(day.problems).toEqual([]);
        expect(timesOf('POST /api/sync')).toBeGreaterThanOrEqual(size.syncs);
        expect(timesOf('POST /api/auth/signin')).toBe(size.signIns);
        expect(timesOf('run with ')).toBe(size.minutes);
        expect(day.bootstraps).toBe(size.newPhones * Math.min(2, size.groups) + day.rejoined);
        // The link and the end of the group with the ten guests are two more than the people make.
        expect(changes).toHaveLength(size.changes + 2);
        const answers = changes.map((id) => results.get(id));
        expect(new Set(answers.flat())).toEqual(new Set([200]));
        expect(answers.filter((each) => each?.length === 2)).toHaveLength(1);
        expect(day.stored).toBe(changes.length);
        expect([day.replays, day.rejoined, day.left]).toEqual([1, 10, 0]);
        if (size.minutes === 1_440) expect(day.edits).toBeGreaterThan(size.changes / 10);
        expect(total.written).toBeGreaterThan(changes.length);
        // So did its jobs: three each hour, which come again, five more on a Sunday, and the end of the
        // deleted group. Some sweeps take more than one run.
        const hours = Math.ceil((size.minutes - 5) / 60);
        expect(day.jobs).toMatchObject({ 'analytics again': hours, 'purge_group done': 1 });
        expect(day.jobs['sweep again']).toBeGreaterThanOrEqual(2 * hours + 5);
        expect(
          Object.keys(day.jobs).filter((job) => !/ (?:done|again|released)$/.test(job)),
        ).toEqual([]);

        // Nothing was asked of the database that no request and no run has in its line.
        const lines = Object.values(by).reduce<Omit<Cost, 'n'>>(
          (sum, cost) => ({ read: sum.read + cost.read, written: sum.written + cost.written }),
          { read: 0, written: 0 },
        );
        expect(lines).toEqual({ read: total.read, written: total.written });
        expect(total.read, report).toBeLessThanOrEqual(read);
        expect(total.written, report).toBeLessThanOrEqual(written);
      },
      900_000,
    );

  it('has limits that leave the free plan room', () => {
    for (const { share, read, written } of Object.values(DAYS)) {
      expect(read).toBeLessThanOrEqual((FREE.read * share) / 100);
      expect(written).toBeLessThanOrEqual((FREE.written * share) / 100);
    }
  });
});
