import { HOT_STATEMENTS } from '@pitchkin/db';
import { DAY_MS, HOUR_MS } from '../day';
import type { Stmt } from '../ports/db';

/** The minutes of an hour in which its jobs are seeded: five runs, of which any one is enough. */
const [FIRST, LAST] = [5, 9];
const MINUTE_MS = 60_000;
/** The start of a period, from the start of its hour. */
const OFFSET = FIRST * MINUTE_MS;

const HOURLY = ['sweep:counters', 'sweep:alerts', 'analytics:hourly'];
const DAILY = ['sweep:devices', 'sweep:invites', 'sweep:retention'];
const WEEKLY = ['sweep:dormant', 'sweep:refold'];

/** The day of the week of a time in UTC, 0 for Sunday. */
const weekday = (ms: number): number => new Date(ms).getUTCDay();

/** The next start of a period after a time. A job that ends late still finds the start that follows it. */
const nextOf = (now: number, period: number): number =>
  (Math.floor((now - OFFSET) / period) + 1) * period + OFFSET;

/** Minute 5 of the next hour. */
export const nextHourly = (now: number): number => nextOf(now, HOUR_MS);
/** 00:05 UTC of the next day. */
export const nextDaily = (now: number): number => nextOf(now, DAY_MS);
/** 00:05 UTC of the next Sunday. */
export function nextWeekly(now: number): number {
  const next = nextDaily(now);
  return next + ((7 - weekday(next)) % 7) * DAY_MS;
}

/**
 * The jobs that there must be at a time; none outside the minutes for it. Each of them queues itself
 * for its next period, so this only brings back one that was lost.
 */
export function seedJobs(now: number): { id: string; kind: string; due_at: number }[] {
  const minute = Math.floor((now % HOUR_MS) / MINUTE_MS);
  if (minute < FIRST || minute > LAST) return [];
  const midnight = Math.floor((now % DAY_MS) / HOUR_MS) === 0;
  const ids = [
    ...HOURLY,
    ...(midnight ? DAILY : []),
    ...(midnight && weekday(now) === 0 ? WEEKLY : []),
  ];
  const start = now - (now % HOUR_MS) + OFFSET;
  return ids.map((id) => ({ id, kind: id.split(':')[0] ?? id, due_at: start }));
}

/** Adds the jobs that there must be at a time and are not there; nothing outside the minutes for it. */
export function seedStmts(now: number): Stmt[] {
  const jobs = seedJobs(now).map((job) => ({ ...job, payload: null, created_at: now }));
  if (jobs.length === 0) return [];
  return [{ sql: HOT_STATEMENTS.insertJobs, params: [JSON.stringify(jobs)] }];
}
