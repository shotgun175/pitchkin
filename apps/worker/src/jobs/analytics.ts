import { HOT_STATEMENTS } from '@pitchkin/db';
import { utcDay } from '../day';
import type { Stmt } from '../ports/db';
import { nextHourly } from './seed';
import { ownerAlertStmt } from './thresholds';
import type { JobDef } from './types';

/** Puts Cloudflare's own numbers in the place of what the isolates counted, once an hour. */
export const analytics: JobDef = {
  kind: 'analytics',
  heavy: false,
  worst: { queries: 2, written: 6 },
  pausable: false,
  run: async (_job, { deps, now, budget }) => {
    budget.takeFetch();
    const totals = await deps.analytics.today(now);
    const writes: Stmt[] = [];
    if (totals === 'auth') writes.push(ownerAlertStmt('analytics_auth', now));
    else if (typeof totals !== 'string') {
      const { requests, rowsRead, rowsWritten } = totals;
      const counts = { requests, d1_rows_read: rowsRead, d1_rows_written: rowsWritten };
      writes.push({
        sql: HOT_STATEMENTS.usageSet,
        params: [utcDay(now), JSON.stringify(counts)],
      });
    }
    return { result: { r: 'again', dueAt: nextHourly(now), payload: null }, writes };
  },
};
