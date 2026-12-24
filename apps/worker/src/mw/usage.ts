import { HOT_STATEMENTS } from '@pitchkin/db';
import { CSP_DIRECTIVES, type SyncRequest } from '@pitchkin/engine';
import { utcDay } from '../day';
import type { Deps } from '../deps';
import { ownerAlertStmt } from '../jobs/thresholds';
import type { Ctx } from '../route';

/** Everything that is counted for a day. A name comes from this list only, so none can hold personal data. */
export type Metric =
  | 'requests'
  | 'd1_queries'
  | 'd1_rows_read'
  | 'd1_rows_written'
  | 'ops'
  | 'accounts'
  | 'groups'
  | 'scans'
  | 'neurons'
  | 'receipt_bytes'
  | 'push_sent'
  | 'push_auth_errors'
  | 'push_lost'
  | 'purge_rows'
  | 'job_failed'
  | 'join'
  | 'join_fail'
  | 'join_cap'
  | 'join_after_reset'
  | 'signin_fail'
  | 'recovery_fail'
  | 'bad_origin'
  | 'csp'
  | `csp:${(typeof CSP_DIRECTIVES)[number]}`
  | 'sums_off'
  | 'wa_counter_regression';

/** How long an isolate counts before it writes, in milliseconds. */
const FLUSH_MS = 15 * 60_000;
/**
 * What stands for somebody who tries to get in. An isolate can end before it writes, and nothing else
 * would tell of these, so they are written right away, and then once a minute or when some of them wait.
 */
const ATTACKS = [
  'signin_fail',
  'recovery_fail',
  'wa_counter_regression',
  'join_cap',
  'join_fail',
] as const satisfies readonly Metric[];
/** How long an isolate waits between two writes of those, in milliseconds. */
const ATTACKS_MS = 60_000;
/** How many of those may wait for that. */
const ATTACKS_WAITING = 10;
/** Half of the rows that D1's Free plan reads in a day. */
const HALF_OF_READS = 2_500_000;

/** What one isolate counted since it last wrote its totals to the database. */
export class Usage {
  #counts: Record<string, number> = {};
  #flushedAt: number | null = null;
  #attacksAt: number | null = null;
  /** The rows read that the database had for a day when this isolate last wrote. */
  #stored = { day: '', rowsRead: 0 };

  /** Adds to a metric. */
  add(metric: Metric, n: number): void {
    this.#counts[metric] = (this.#counts[metric] ?? 0) + n;
  }

  /**
   * Says whether it is time to write, and what; it says so once. Everything is due after 15 minutes, of
   * which an isolate's first are quiet too, and signs of an attack are due at once.
   */
  flushDue(now: number): 'all' | 'attacks' | false {
    this.#flushedAt ??= now;
    if (now - this.#flushedAt > FLUSH_MS) {
      this.#flushedAt = now;
      this.#attacksAt = now;
      return 'all';
    }
    const waiting = ATTACKS.reduce((sum, metric) => sum + (this.#counts[metric] ?? 0), 0);
    if (waiting === 0) return false;
    const lately = this.#attacksAt !== null && now - this.#attacksAt <= ATTACKS_MS;
    if (lately && waiting < ATTACKS_WAITING) return false;
    this.#attacksAt = now;
    return 'attacks';
  }

  /** Gives the counts, all or those of attacks alone, and starts them again from nothing. */
  take(what: 'all' | 'attacks' = 'all'): Record<string, number> {
    const wanted: readonly string[] = what === 'all' ? Object.keys(this.#counts) : ATTACKS;
    const entries = Object.entries(this.#counts);
    this.#counts = Object.fromEntries(entries.filter(([metric]) => !wanted.includes(metric)));
    return Object.fromEntries(entries.filter(([metric]) => wanted.includes(metric)));
  }

  /** Puts back counts that could not be written. */
  restore(counts: Record<string, number>): void {
    for (const [metric, n] of Object.entries(counts)) this.add(metric as Metric, n);
  }

  /** Remembers what the database has for a day. */
  stored(day: string, rowsRead: number): void {
    this.#stored = { day, rowsRead };
  }

  /** Says whether more than half of a day's rows have been read, as far as this isolate knows. */
  pastHalf(now: number): boolean {
    const { day, rowsRead } = this.#stored;
    const before = day === utcDay(now) ? rowsRead : 0;
    return before + (this.#counts['d1_rows_read'] ?? 0) > HALF_OF_READS;
  }
}

/** The rows read of a day. */
const ROWS_READ = "SELECT value FROM usage_daily WHERE day = ?1 AND metric = 'd1_rows_read'";

/**
 * Adds what an isolate counted to the totals of the day. Counts that cannot be written are kept. When half
 * of the rows of a day were read, the owner is told.
 */
export async function flushUsage(
  { db, usage }: Pick<Deps, 'db' | 'usage'>,
  now: number,
  what: 'all' | 'attacks' = 'all',
): Promise<void> {
  const counts = usage.take(what);
  if (Object.keys(counts).length === 0) return;
  const day = utcDay(now);
  const add = { sql: HOT_STATEMENTS.usageUpsert, params: [day, JSON.stringify(counts)] };
  try {
    if (what === 'attacks') {
      await db.batch([add]);
      return;
    }
    const [, total] = await db.batch([add, { sql: ROWS_READ, params: [day] }]);
    usage.stored(day, Number(total?.rows[0]?.['value'] ?? 0));
  } catch (error) {
    usage.restore(counts);
    throw error;
  }
  if (usage.pastHalf(now)) await db.batch([ownerAlertStmt('d1_rows_read', now)]);
}

/** Counts what a phone tells: violations of the content policy by directive only, and groups that are off. */
export function countDiag(ctx: Ctx, diag: SyncRequest['diag']): void {
  if (diag === null) return;
  if (diag.csp > 0) ctx.count('csp', diag.csp);
  if (diag.sums > 0) ctx.count('sums_off', diag.sums);
  for (const directive of CSP_DIRECTIVES) {
    const n = diag.dirs[directive] ?? 0;
    if (n > 0) ctx.count(`csp:${directive}`, n);
  }
}
