import type { AccountEventKind } from '@pitchkin/engine';
import type { Target } from '../push/send';
import type { Subscription } from '../push/subscription';
import { liveDevices, metaOf, pushTo, ROTATED, targetOf, timeOf } from './push';
import type { JobDef, LeasedJob, Run } from './types';

/** How soon the targets that are left come next, in milliseconds. */
const NEXT_MS = 60_000;

/** A target of a later run. A device is named alone: its subscription is read when it is its turn. */
type Left = { tries?: number; at?: number } & (
  { d: string } | { sub: Subscription; runs?: number }
);

/** What an alert says and whom it still has to reach. */
type Alert = {
  /** The event and the label of the device behind it. */
  e: AccountEventKind;
  l: string;
  /** The subscriptions that were copied before the devices lost them, as a browser writes them. */
  subs?: { endpoint: string; keys: { p256dh: string; auth: string } }[];
  left?: Left[];
};

/** A target, and the time before which its push service wants nothing. */
type Timed = { target: Target; at?: number };

/** The payload of an alert, or null when it is none. */
function read(text: string | null): Alert | null {
  const alert = JSON.parse(text ?? 'null') as Partial<Alert> | null;
  return typeof alert?.e === 'string' && typeof alert.l === 'string' ? (alert as Alert) : null;
}

/** Whom an alert has to reach now. */
async function targetsOf(run: Run, job: LeasedJob, { subs, left }: Alert): Promise<Timed[]> {
  if (left === undefined && subs !== undefined)
    return subs.map(({ endpoint, keys }) => ({
      target: { deviceId: null, sub: { endpoint, ...keys } },
    }));
  const copied = (left ?? []).flatMap((each) => {
    if (!('sub' in each)) return [];
    const { at, ...rest } = each;
    return [{ target: { deviceId: null, ...rest }, ...(at === undefined ? {} : { at }) }];
  });
  const named = new Map((left ?? []).flatMap((each) => ('d' in each ? [[each.d, each]] : [])));
  if (left !== undefined && named.size === 0) return copied;
  // A device that was signed out since is not among them.
  const seq = Number(job.id.split(':')[2]);
  const live = await liveDevices(run, job.ref_id ?? '', Number.isSafeInteger(seq) ? seq : null);
  const devices = live.flatMap((device) => {
    const target = targetOf(device);
    if (left === undefined) return [{ target }];
    const mine = named.get(device.id);
    if (mine === undefined) return [];
    const { tries, at } = mine;
    return [
      {
        target: { ...target, ...(tries === undefined ? {} : { tries }) },
        ...(at === undefined ? {} : { at }),
      },
    ];
  });
  return [...copied, ...devices];
}

/** A target as the payload keeps it for a later run. */
function keep({ target: { deviceId, ...copied }, at }: Timed): Left {
  const { tries } = copied;
  const when = at === undefined ? {} : { at };
  if (deviceId === null) return { ...copied, ...when };
  return { d: deviceId, ...(tries === undefined ? {} : { tries }), ...when };
}

/**
 * Tells the other devices of an account about something that happened to it, at any hour and whatever
 * their notice settings are. The addresses that its payload holds leave it as they are served, and all
 * of them with the job.
 */
export const alert: JobDef = {
  kind: 'alert',
  heavy: false,
  // Two reads, what came of the sends, and the sends of a usual run; more go only as far as they fit.
  worst: { queries: 8, written: 40 },
  pausable: false,
  sends: true,
  run: async (job, run) => {
    const about = read(job.payload);
    if (about === null) return { result: { r: 'final', code: 'job_payload' }, writes: [] };
    const { now } = run;
    const { e, l } = about;
    const targets = await targetsOf(run, job, about);
    const later = targets.filter(({ at }) => at !== undefined && at > now);
    const due = targets.filter((each) => !later.includes(each)).map(({ target }) => target);
    const meta = await metaOf(run, ROTATED);
    const { result, writes } = await pushTo(
      run,
      due,
      { v: 1, k: 'security', e, l },
      { scope: job.id, urgency: 'normal', rotatedAt: timeOf(meta.get(ROTATED)) },
    );
    const left: Timed[] = [
      ...result.left.map((target) => {
        const at = result.limited.get(new URL(target.sub.endpoint).origin);
        return { target, ...(at === undefined ? {} : { at }) };
      }),
      ...later,
    ];
    if (left.length === 0) return { result: { r: 'done' }, writes };
    const dueAt = Math.min(...left.map(({ at }) => at ?? now + NEXT_MS));
    const payload = JSON.stringify({ e, l, left: left.map(keep) } satisfies Alert);
    return { result: { r: 'again', dueAt, payload }, writes };
  },
};
