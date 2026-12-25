import { HOT_STATEMENTS, type ResetStateRow } from '@pitchkin/db';
import { DAY_MS, nextUtcDay, utcDay } from './day';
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
  | 'passkey'
  | 'fresh'
  | 'push_sub'
  | 'reset'
  | 'reset_all'
  | 'reset_other'
  | 'recovery_fail'
  | 'pwned'
  | 'pwned_all'
  | 'bootstrap'
  | 'history'
  | 'forget';

/** A limit: how many in a UTC day, and the code of a refusal. */
export type Cap = {
  n: number;
  /** Null for those whose refusal must look like a success. */
  code: 'rate_limited' | 'daily_cap' | 'reset_busy' | null;
};

/** The limits, before CAP_SCALE. */
export const CAPS = {
  join: { n: 30, code: 'rate_limited' },
  rejoin: { n: 10, code: 'rate_limited' },
  join_fail: { n: 10, code: 'rate_limited' },
  invite_fail: { n: 10, code: 'rate_limited' },
  signin: { n: 20, code: 'rate_limited' },
  // By account, and apart from the passwords: who has only the one must not lock out the other.
  passkey: { n: 20, code: 'rate_limited' },
  fresh: { n: 30, code: 'rate_limited' },
  push_sub: { n: 20, code: 'rate_limited' },
  // A refusal here would tell a stranger that an address was asked for before.
  reset: { n: 3, code: null },
  // Emails to addresses that belong to an account here. The setting CAP_RESET_DAY takes the place of the
  // number, and OTHER_RESETS times as many requests for all other addresses are passed on to Google, so
  // that made-up ones keep nobody from an email.
  reset_all: { n: 50, code: 'reset_busy' },
  reset_other: { n: 200, code: null },
  recovery_fail: { n: 10, code: 'rate_limited' },
  pwned: { n: 10, code: 'rate_limited' },
  pwned_all: { n: 300, code: 'rate_limited' },
  bootstrap: { n: 3, code: 'daily_cap' },
  history: { n: 300, code: 'daily_cap' },
  forget: { n: 3, code: 'daily_cap' },
} as const satisfies Record<CapName, Cap>;

/**
 * The names of the counters that hold the id of a group, which comes right after the name, so that they
 * are found and deleted by it when the group is erased.
 */
export const GROUP_COUNTERS = ['join', 'rejoin', 'bootstrap', 'newjoin', 'reset_watch'] as const;

/** How many requests for addresses of nobody here there may be for each reset email of a day. */
const OTHER_RESETS = 4;

/** The caps that answer with a code; the others are taken with takeCap alone. */
export type RefusingCap = Exclude<CapName, 'reset' | 'reset_other'>;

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
  /** Rows as the database counts them, which is more than the rows of its tables. */
  guestRows: 50_000,
  accountRows: 100_000,
};

/** The ops on a page of a device that has read all of them: it goes on, but slowly. */
export const SLOW_PAGE_ROWS = 10;

/**
 * The groups without a place of the caller's that one sync says the reason for, and those of a device
 * that has read all its rows. A phone drops a group when it hears the reason, so it never holds many.
 */
export const GONE_GROUPS = 50;
export const SLOW_GONE_GROUPS = 10;

/** The counter of a cap for some ids; the caps everyone shares take none. */
export function bucketName(cap: CapName, ...ids: string[]): string {
  return cap.endsWith('_all') ? `${cap.slice(0, -4)}:*` : [cap, ...ids].join(':');
}

/** How many a cap allows with these settings. */
function limitOf(cap: CapName, config: Config): number {
  const { capResetDay, capScale } = config;
  if (cap === 'reset_all') return capResetDay * capScale;
  if (cap === 'reset_other') return capResetDay * OTHER_RESETS * capScale;
  return CAPS[cap].n * capScale;
}

/** The UTC day a time is in, in which a cap counts. */
function windowOf(now: number): { start: number; end: number } {
  const end = nextUtcDay(now);
  return { start: end - DAY_MS, end };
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
  const { start, end } = windowOf(now);
  const bucket = bucketName(cap, ...ids);
  return (await deps.db.first(HOT_STATEMENTS.counterTake, bucket, start, end, limit)) !== null;
}

/** Ends the request with the code of a cap and the time its day ends. */
export function refuseCap({ now }: Ctx, cap: RefusingCap): never {
  return fail(CAPS[cap].code, { retryAfter: secondsTo(windowOf(now).end, now) });
}

/** Takes one of a cap, or ends the request with its refusal. */
export async function requireCap(ctx: Ctx, cap: RefusingCap, ...ids: string[]): Promise<void> {
  if (!(await takeCap(ctx, cap, ...ids))) refuseCap(ctx, cap);
}

/**
 * Asks which limit a request for a reset email counts against, and whether that has room. It asks the
 * same one question for every address, and takes nothing.
 */
export async function resetState(
  { deps, now }: Ctx,
  address: string,
): Promise<{ cap: 'reset_all' | 'reset_other'; hasRoom: boolean; isBusy: boolean }> {
  const { start } = windowOf(now);
  const buckets = [bucketName('reset_all'), bucketName('reset_other')] as const;
  const row = await deps.db.first<ResetStateRow>(
    HOT_STATEMENTS.resetState,
    ...buckets,
    start,
    address,
  );
  const { known_used = 0, other_used = 0, is_known = 0 } = row ?? {};
  const isBusy = known_used >= limitOf('reset_all', deps.env);
  const cap = is_known === 1 ? 'reset_all' : 'reset_other';
  return { cap, hasRoom: is_known === 1 || other_used < limitOf(cap, deps.env), isBusy };
}

/** Says whether a device has read all the rows it may read today. */
export function hasReadAll({ session, deps }: Ctx): boolean {
  if (session === null) return false;
  const most = session.kind === 'account' ? DAILY.accountRows : DAILY.guestRows;
  return session.rowsToday >= most * deps.env.capScale;
}

/** The whole seconds until the daily limits start again. */
export const secondsToNextDay = ({ now }: Ctx): number => secondsTo(nextUtcDay(now), now);

/** Ends the request when its device has read all the rows it may read today. */
export function requireRowBudget(ctx: Ctx): void {
  if (hasReadAll(ctx)) fail('daily_cap', { retryAfter: secondsToNextDay(ctx) });
}

/**
 * The rows that each sync may read uncounted, as the database counts them. So many requests as fit into
 * a day of the free plan stay below its rows even when each reads this many.
 */
const FREE_ROWS = 40;

/** Counts what a sync has read, whatever it was for, but for the first few rows. */
export function addSyncRows(ctx: Ctx): void {
  addRowsRead(ctx, Math.max(0, ctx.deps.db.usage.rowsRead - FREE_ROWS));
}

/** Counts rows a device read, once its answer is on its way. */
export function addRowsRead(ctx: Ctx, rows: number): void {
  const { session, deps, now } = ctx;
  if (session === null || rows === 0) return;
  ctx.wait(deps.db.run(HOT_STATEMENTS.takeRows, session.deviceId, utcDay(now), rows));
}
