import { alert } from './alert';
import { analytics } from './analytics';
import { ownerAlert } from './owner-alert';
import { sweepAlerts } from './thresholds';
import type { JobDef } from './types';

/** How each job is done, by its kind; a sweep by its id, since all sweeps have one kind. */
export const JOBS: ReadonlyMap<string, JobDef> = new Map([
  [alert.kind, alert],
  [ownerAlert.kind, ownerAlert],
  [analytics.kind, analytics],
  ['sweep:alerts', sweepAlerts],
]);
