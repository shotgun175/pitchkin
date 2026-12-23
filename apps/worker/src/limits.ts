import { HOT_STATEMENTS } from '@pitchkin/db';
import { DAY_MS, HOUR_MS, nextUtcDay, utcDay } from './day';
import type { Config } from './env';
import { fail } from './mw/problem';
import type { InternalCode } from './ports/logger';
import type { Ctx } from './route';

export { nextUtcDay, utcDay };

/** Everything that is limited by a counter. A name ending in _all is shared by everyone. */
export type CapName =
  | 'join'
  | 'rejoin'
  | 'join_fail'
  | 'invite_fail'
  | 'signin'
  | 'fresh'
  | 'push_sub'
  | 'reset'
  | 'reset_all'
  | 'recovery_fail'
  | 'recovery_all'
  | 'pwned'
  | 'pwned_all'
  | 'bootstrap'
  | 'history'
  | 'forget';

/** A limit: how many in a fixed UTC hour or day, and the code of a refusal. */
export type Cap = {
  n: number;
  window: 'hour' | 'day';
  /** Null for the one whose refusal must look like a success. */
  code: 'rate_limited' | 'daily_cap' | 'reset_busy' | null;
};

/** The limits, before CAP_SCALE. */
export const CAPS = {
  join: { n: 30, window: 'day', code: 'rate_limited' },
  rejoin: { n: 10, window: 'day', code: 'rate_limited' },
  join_fail: { n: 10, window: 'day', code: 'rate_limited' },
  invite_fail: { n: 10, window: 'day', code: 'rate_limited' },
  signin: { n: 20, window: 'day', code: 'rate_limited' },
  fresh: { n: 30, window: 'day', code: 'rate_limited' },
  push_sub: { n: 20, window: 'day', code: 'rate_limited' },
  // A refusal here would tell a stranger that an address was asked for before.
  reset: { n: 3, window: 'day', code: null },
  // The setting CAP_RESET_DAY takes the place of this number.
  reset_all: { n: 50, window: 'day', code: 'reset_busy' },
  recovery_fail: { n: 10, window: 'day', code: 'rate_limited' },
  recovery_all: { n: 60, window: 'hour', code: 'rate_limited' },
  pwned: { n: 10, window: 'day', code: 'rate_limited' },
  pwned_all: { n: 300, window: 'day', code: 'rate_limited' },
  bootstrap: { n: 3, window: 'day', code: 'daily_cap' },
  history: { n: 300, window: 'day', code: 'daily_cap' },
  forget: { n: 3, window: 'day', code: 'daily_cap' },
} as const satisfies Record<CapName, Cap>;

/** The caps that answer with a code; the others are taken with takeCap alone. */
export type RefusingCap = Exclude<CapName, 'reset'>;

/** What a device and a group may do in a UTC day, before CAP_SCALE. */
export const DAILY = {
  guestOps: 300,
  accountOps: 1_000,
  groupOps: 2_000,
  /** Bytes of ops, counted as the JSON text of their state, patch and delta. */
  deviceBytes: 4_194_304,
  groupBytes: 16_777_216,
  /** Resets of a group's link, by its guests and by the accounts in it. */
  guestResets: 10,
  accountResets: 20,
  /** Deletions of a group, by the same. A restore has no limit but that something was deleted. */
  guestDeletes: 10,
  accountDeletes: 20,
  rowsRead: 50_000,
};

/** The ops on a page of a device that has read all of them: it goes on, but slowly. */
export const SLOW_PAGE_ROWS = 50;

/** The counter of a cap for some ids; the caps everyone shares take none. */
export function bucketName(cap: CapName, ...ids: string[]): string {
  return cap.endsWith('_all') ? `${cap.slice(0, -4)}:*` : [cap, ...ids].join(':');
}

/** How many a cap allows with these settings. */
function limitOf(cap: CapName, config: Config): number {
  return (cap === 'reset_all' ? config.capResetDay : CAPS[cap].n) * config.capScale;
}

/** The window of a cap a time is in. */
function windowOf(cap: CapName, now: number): { start: number; end: number } {
  const length = CAPS[cap].window === 'hour' ? HOUR_MS : DAY_MS;
  const start = Math.floor(now / length) * length;
  return { start, end: start + length };
}

/** The whole seconds until a time, for Retry-After. */
const secondsTo = (end: number, now: number): number => Math.ceil((end - now) / 1_000);

/** A route that takes a cap it does not declare. */
class CapNotListedError extends Error {
  readonly code: InternalCode = 'cap_not_listed';
}

/**
 * Takes one of a cap, in one step, so that two requests together cannot pass it. False when nothing is
 * left; then nothing is written.
 */
export async function takeCap(ctx: Ctx, cap: CapName, ...ids: string[]): Promise<boolean> {
  const { deps, now, limits } = ctx;
  if (!limits.includes(cap)) throw new CapNotListedError(cap);
  const limit = limitOf(cap, deps.env);
  // The statement lets the first call of a window through whatever the limit is.
  if (limit < 1) return false;
  const { start, end } = windowOf(cap, now);
  const bucket = bucketName(cap, ...ids);
  return (await deps.db.first(HOT_STATEMENTS.counterTake, bucket, start, end, limit)) !== null;
}

/** Ends the request with the code of a cap and the time its window ends. */
export function refuseCap({ now }: Ctx, cap: RefusingCap): never {
  return fail(CAPS[cap].code, { retryAfter: secondsTo(windowOf(cap, now).end, now) });
}

/** Takes one of a cap, or ends the request with its refusal. */
export async function requireCap(ctx: Ctx, cap: RefusingCap, ...ids: string[]): Promise<void> {
  if (!(await takeCap(ctx, cap, ...ids))) refuseCap(ctx, cap);
}

/**
 * Ends the request as requireCap would when nothing of a cap is left, but takes none. For a request that
 * uses nothing up and must still answer as one that does.
 */
export async function requireLeft(ctx: Ctx, cap: RefusingCap, ...ids: string[]): Promise<void> {
  const { start, end } = windowOf(cap, ctx.now);
  const wanted = JSON.stringify([{ b: bucketName(cap, ...ids), w: start }]);
  const row = await ctx.deps.db.first<{ n: number }>(HOT_STATEMENTS.countersRead, wanted);
  if ((row?.n ?? 0) < limitOf(cap, ctx.deps.env)) return;
  fail(CAPS[cap].code, { retryAfter: secondsTo(end, ctx.now) });
}

/** Says whether a device has read all the rows it may read today. */
export function hasReadAll({ session, deps }: Ctx): boolean {
  return (session?.rowsToday ?? 0) >= DAILY.rowsRead * deps.env.capScale;
}

/** The whole seconds until the daily limits start again. */
export const secondsToNextDay = ({ now }: Ctx): number => secondsTo(nextUtcDay(now), now);

/** Ends the request when its device has read all the rows it may read today. */
export function requireRowBudget(ctx: Ctx): void {
  if (hasReadAll(ctx)) fail('daily_cap', { retryAfter: secondsToNextDay(ctx) });
}

/**
 * How many rows of tables are in what D1 counts for a page that ends by its bytes. It steps through
 * each of its ops two times more to add those up, which must not use up a device's day.
 *
 * @param perOp - The rows of tables that the page reads for each of its ops.
 */
export const tableRows = (rowsRead: number, perOp = 1): number =>
  Math.round((rowsRead * perOp) / (perOp + 2));

/** The rows a sync may read uncounted: 100 new ops, its own few, and the caller's place in each group. */
const FREE_ROWS = { sync: 110, perGroup: 3 };

/** Counts what a sync read beyond what one that keeps up reads. */
export function addSyncRows(ctx: Ctx, rows: number, groups: number): void {
  addRowsRead(ctx, Math.max(0, rows - FREE_ROWS.sync - FREE_ROWS.perGroup * groups));
}

/** Counts rows a device read, once its answer is on its way. */
export function addRowsRead(ctx: Ctx, rows: number): void {
  const { session, deps, now } = ctx;
  if (session === null || rows === 0) return;
  ctx.wait(deps.db.run(HOT_STATEMENTS.takeRows, session.deviceId, utcDay(now), rows));
}
