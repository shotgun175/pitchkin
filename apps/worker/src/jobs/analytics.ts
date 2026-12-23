import { HOT_STATEMENTS } from '@pitchkin/db';
import { DAY_MS, utcDay } from '../day';
import type { Stmt } from '../ports/db';
import { nextHourly } from './seed';
import { ownerAlertStmt } from './thresholds';
import type { JobDef } from './types';

/** What the job keeps from one hour to the next: since when the numbers cannot be had. */
type Failing = { since: number };

/**
 * Raises what the isolates counted to Cloudflare's own numbers, once an hour. It tells the owner when the
 * token is refused, and when the numbers cannot be had for a day: the limits then go by guesses alone.
 */
export const analytics: JobDef = {
  kind: 'analytics',
  heavy: false,
  worst: { queries: 2, written: 6 },
  pausable: false,
  run: async ({ payload }, { deps, now, budget }) => {
    budget.takeFetch();
    const totals = await deps.analytics.today(now);
    const writes: Stmt[] = [];
    let failing: Failing | null = null;
    if (totals === 'failed') {
      failing = (JSON.parse(payload ?? 'null') as Failing | null) ?? { since: now };
      if (now - failing.since >= DAY_MS) writes.push(ownerAlertStmt('analytics_auth', now));
    } else if (totals === 'auth') writes.push(ownerAlertStmt('analytics_auth', now));
    else if (totals !== 'off') {
      const { requests, rowsRead, rowsWritten } = totals;
      const counts = { requests, d1_rows_read: rowsRead, d1_rows_written: rowsWritten };
      writes.push({
        sql: HOT_STATEMENTS.usageSet,
        params: [utcDay(now), JSON.stringify(counts)],
      });
    }
    return {
      result: {
        r: 'again',
        dueAt: nextHourly(now),
        payload: failing === null ? null : JSON.stringify(failing),
      },
      writes,
    };
  },
};
