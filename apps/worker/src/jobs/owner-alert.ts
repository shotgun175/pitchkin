import { DAY_MS, HOUR_MS } from '../day';
import { liveDevices, metaOf, pushTo, ROTATED, targetOf, timeOf } from './push';
import type { OwnerMetric } from './thresholds';
import type { JobDef, JobResult } from './types';

/** What an alert to the owner is about, when it was raised, and how it was closed. */
type OwnerAlert = { m: OwnerMetric; s?: 'sent' | 'late'; at: number };

/** The account of the owner, which the first sign-up of an environment stores. */
const OWNER = 'owner_setup_done';
/** How lately a phone was seen for its push service's word to count, in milliseconds. */
const SEEN_MS = 7 * DAY_MS;
/** How long an alert that reaches no phone stays open. */
const OPEN_MS = 6 * HOUR_MS;
/** When a closed alert goes, after the end of its day: late enough for that day's last ones. */
const GONE_MS = 10 * 60_000;

/** The payload of an alert, or null when it is none. */
function read(text: string | null): OwnerAlert | null {
  const alert = JSON.parse(text ?? 'null') as Partial<OwnerAlert> | null;
  return typeof alert?.m === 'string' && typeof alert.at === 'number'
    ? (alert as OwnerAlert)
    : null;
}

/**
 * Tells the owner's phones that something needs a look, by its code. The alert stays open until the push
 * service took it for a phone in use, so that the check from outside tells the owner otherwise. A closed
 * one stays for the rest of its day: the same thing alerts once a day.
 */
export const ownerAlert: JobDef = {
  kind: 'owner_alert',
  heavy: false,
  worst: { queries: 8, written: 40 },
  pausable: false,
  sends: true,
  run: async (job, run) => {
    const about = read(job.payload);
    if (about === null) return { result: { r: 'final', code: 'job_payload' }, writes: [] };
    const { now } = run;
    const { m, at } = about;
    const gone = Date.parse(job.id.slice(-10)) + DAY_MS + GONE_MS;
    const close = (s: OwnerAlert['s']): JobResult => ({
      r: 'again',
      dueAt: gone,
      payload: JSON.stringify({ m, s, at }),
    });
    if (about.s !== undefined)
      return { result: now >= gone ? { r: 'done' } : close(about.s), writes: [] };

    const meta = await metaOf(run, OWNER, ROTATED);
    const owner = meta.get(OWNER);
    const devices = owner === undefined ? [] : await liveDevices(run, owner, null);
    const { result, writes } = await pushTo(
      run,
      // Only a phone in use closes the alert, so those come first: a run may not reach all of them.
      devices.toSorted((a, b) => b.last_seen_at - a.last_seen_at).map(targetOf),
      { v: 1, k: 'owner', m },
      { scope: `owner:${m}`, urgency: 'high', rotatedAt: timeOf(meta.get(ROTATED)) },
    );
    const inUse = new Set(
      devices.filter((each) => each.last_seen_at >= now - SEEN_MS).map(({ id }) => id),
    );
    if (result.done.some(({ d }) => inUse.has(d))) return { result: close('sent'), writes };
    if (now - at >= OPEN_MS) return { result: close('late'), writes };
    const dueAt = Math.max(now + HOUR_MS, ...result.left.map(({ at: until }) => until ?? 0));
    return { result: { r: 'again', dueAt, payload: JSON.stringify({ m, at }) }, writes };
  },
};
