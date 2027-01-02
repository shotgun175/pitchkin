import type { AccountEventKind } from '@pitchkin/engine';
import type { Later, Target } from '../push/send';
import type { Subscription } from '../push/subscription';
import { liveDevices, metaOf, pushTo, ROTATED, stillLive, targetOf, timeOf } from './push';
import type { JobDef, LeasedJob, Run } from './types';

/** The longest that a push service may hold up an alert, in seconds. */
const MAX_WAIT = 900;

/** A target of a later run. A device is named alone: its subscription is read when it is its turn. */
type Left = { tries?: number; runs?: number; at?: number } & (
  { d: string } | { sub: Subscription }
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

/** The payload of an alert, or null when it is none. */
function read(text: string | null): Alert | null {
  const alert = JSON.parse(text ?? 'null') as Partial<Alert> | null;
  return typeof alert?.e === 'string' && typeof alert.l === 'string' ? (alert as Alert) : null;
}

/** The live devices of the account of an alert, but for the one that did what it is about. */
async function live(run: Run, job: LeasedJob): Promise<Target[]> {
  const seq = Number(job.id.split(':')[2]);
  const event = Number.isSafeInteger(seq) ? seq : null;
  return (await liveDevices(run, job.ref_id ?? '', event)).map(targetOf);
}

/** Whom an alert has to reach now. */
async function targetsOf(run: Run, job: LeasedJob, { subs, left }: Alert): Promise<Later[]> {
  if (left === undefined && subs !== undefined)
    return subs.map(({ endpoint, keys }) => ({
      target: { deviceId: null, sub: { endpoint, ...keys } },
    }));
  if (left === undefined) return (await live(run, job)).map((target) => ({ target }));
  const later = ({ tries, runs, at }: Left, target: Target): Later => ({
    target: {
      ...target,
      ...(tries === undefined ? {} : { tries }),
      ...(runs === undefined ? {} : { runs }),
    },
    ...(at === undefined ? {} : { at }),
  });
  const copied = left.flatMap((each) =>
    'sub' in each ? [later(each, { deviceId: null, sub: each.sub })] : [],
  );
  const named = new Map(left.flatMap((each) => ('d' in each ? [[each.d, each]] : [])));
  if (named.size === 0) return copied;
  // A device that was signed out since is not among them, and one that signed in since takes no place.
  const still = await stillLive(run, job.ref_id ?? '', [...named.keys()]);
  const devices = still.flatMap((device) => {
    const mine = named.get(device.id);
    return mine === undefined ? [] : [later(mine, targetOf(device))];
  });
  return [...copied, ...devices];
}

/** A target as the payload keeps it for a later run. */
function keep({ target: { deviceId, sub, tries, runs }, at }: Later): Left {
  return {
    ...(deviceId === null ? { sub } : { d: deviceId }),
    ...(tries === undefined ? {} : { tries }),
    ...(runs === undefined ? {} : { runs }),
    ...(at === undefined ? {} : { at }),
  };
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
    const ready = targets.filter((each) => !later.includes(each)).map(({ target }) => target);
    // Whoever was not tried yet goes first: addresses that always fail hold up nobody behind them.
    const isTried = ({ runs }: Target): boolean => runs !== undefined;
    const due = [...ready.filter((to) => !isTried(to)), ...ready.filter(isTried)];
    const meta = await metaOf(run);
    const { result, writes } = await pushTo(
      run,
      due,
      { v: 1, k: 'security', e, l },
      {
        scope: job.id,
        urgency: 'normal',
        rotatedAt: timeOf(meta.get(ROTATED)),
        maxWait: MAX_WAIT,
      },
    );
    if (job.ref_id !== null) run.served.add(job.ref_id);
    const left = [...result.left, ...later];
    if (left.length === 0) return { result: { r: 'done' }, writes };
    // While somebody is left whose turn it was not, the alert keeps the time it was due at, which is its
    // place among those of its account: one that was made later does not get in before it. The next run
    // takes it again.
    const dueAt = Math.min(...left.map(({ at }) => at ?? job.due_at));
    const payload = JSON.stringify({
      e,
      l,
      left: left.map(keep),
    } satisfies Alert);
    const tried = left.every(({ target: { runs } }) => runs !== undefined);
    return { result: { r: 'again', dueAt, payload, tried }, writes };
  },
};
