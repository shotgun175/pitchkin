import { alert } from './alert';
import { analytics } from './analytics';
import { ownerAlert } from './owner-alert';
import { purgeGroup } from './purge-group';
import { sweepDormant } from './sweep-dormant';
import { sweepRefold } from './sweep-refold';
import { sweepCounters, sweepDevices, sweepInvites, sweepRetention } from './sweep-simple';
import { sweepAlerts } from './thresholds';
import type { JobDef } from './types';

/** How each job is done, by its kind; a sweep by its id, since all sweeps have one kind. */
export const JOBS: ReadonlyMap<string, JobDef> = new Map([
  [alert.kind, alert],
  [ownerAlert.kind, ownerAlert],
  [analytics.kind, analytics],
  [purgeGroup.kind, purgeGroup],
  ['sweep:alerts', sweepAlerts],
  ['sweep:counters', sweepCounters],
  ['sweep:devices', sweepDevices],
  ['sweep:invites', sweepInvites],
  ['sweep:retention', sweepRetention],
  ['sweep:dormant', sweepDormant],
  ['sweep:refold', sweepRefold],
]);
