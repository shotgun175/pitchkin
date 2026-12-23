import type { CSP_DIRECTIVES } from '@pitchkin/engine';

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
  | 'wa_counter_regression';

/** What one isolate counted since it last wrote its totals to the database. */
export class Usage {
  #counts: Record<string, number> = {};

  /** Adds to a metric. */
  add(metric: Metric, n: number): void {
    this.#counts[metric] = (this.#counts[metric] ?? 0) + n;
  }

  /** Gives the counts and starts again from nothing. */
  take(): Record<string, number> {
    const counts = this.#counts;
    this.#counts = {};
    return counts;
  }
}
