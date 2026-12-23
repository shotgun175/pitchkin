import { HOT_STATEMENTS } from '@pitchkin/db';
import { utcDay } from '../day';
import type { Stmt } from '../ports/db';

/** What the owner is told about: by its code only, which is all that a message holds. */
export type OwnerMetric =
  | 'requests'
  | 'd1_rows_read'
  | 'd1_rows_written'
  | 'neurons'
  | 'ledger_size'
  | 'job_lag'
  | 'push_auth_errors'
  | 'job_failed'
  | 'refold'
  | 'joins'
  | 'join_cap'
  | 'join_after_reset'
  | 'join_fail'
  | 'recovery_fail'
  | 'signin_fail'
  | 'wa_counter_regression'
  | 'bad_origin'
  | 'csp'
  | 'analytics_auth';

/** Queues the alert about a metric, unless the owner was alerted about it on this day already. */
export function ownerAlertStmt(metric: OwnerMetric, now: number): Stmt {
  const job = {
    id: `owner_alert:${metric}:${utcDay(now)}`,
    kind: 'owner_alert',
    due_at: now,
    payload: JSON.stringify({ m: metric, at: now }),
    created_at: now,
  };
  return { sql: HOT_STATEMENTS.insertJobs, params: [JSON.stringify([job])] };
}
