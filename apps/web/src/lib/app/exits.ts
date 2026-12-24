import { OUTBOX_LOCK, SYNC_LOCK, type Reply, type Transport } from '../sync';
import { isHeld, lockWithin } from './lock';
import { clearMarker, hasMarker, setMarker, wipePhone, within } from './wipe';

/** How long a sign-out waits for a round that is under way, and for the server. */
const ROUND = 5_000;
const ANSWER = 8_000;
/** How long it waits for a change of the queue that is under way in another tab, and for another sign-out. */
const QUEUE = 5_000;
const TURN = 1_000;
/** How long the start waits for another tab that finishes the sign-out. */
const OTHER = 40_000;

/**
 * The lock of the tab that signs the phone out. The browser gives locks out in one place, so another tab
 * sees it at once; what one tab writes in localStorage may reach another one late.
 */
const LEAVING = 'pitchkin-leaving';

/** How many changes a sign-out deletes that were not sent. */
export type Loss = { waiting: number; blocked: number };

/** Says whether a sign-out has begun in any tab, for one who holds the lock of the queue. */
export const isLeaving = async (): Promise<boolean> => hasMarker() || (await isHeld(LEAVING));

/**
 * Says whether a sign-out is meant to be finished. While another tab still counts what would be lost, the
 * person may have to be asked again, so this waits for its turn at the queue before it looks.
 */
export async function isCertain(): Promise<boolean> {
  if (!hasMarker()) return false;
  const letGo = await lockWithin(OUTBOX_LOCK, QUEUE);
  letGo?.();
  return hasMarker();
}

/**
 * Begins a sign-out. From the marker on no tab takes a new change, so whatever is counted after it is all
 * that will be lost. When that is more than the person knows of, everything is as before.
 *
 * @param known What the person knows would be lost.
 * @param count Counts what would be lost.
 * @param begun Is called once it is certain, before a change or a round can start again.
 * @returns What lets another sign-out begin, or the count that the person does not know of yet; null when
 *   another tab is at it.
 */
export async function beginLeaving(
  known: Loss,
  count: () => Promise<Loss>,
  begun: () => void,
): Promise<{ letGo: () => void } | { ask: Loss } | null> {
  const isMore = ({ waiting, blocked }: Loss): boolean =>
    waiting + blocked > known.waiting + known.blocked;
  // Most of the time this is enough, and then nothing has to be taken back.
  const first = await count();
  if (isMore(first)) return { ask: first };
  const letGo = await lockWithin(LEAVING, TURN);
  if (letGo === null || hasMarker()) {
    letGo?.();
    return null;
  }
  setMarker();
  const freeQueue = await lockWithin(OUTBOX_LOCK, QUEUE);
  let hasBegun = false;
  try {
    const all = await count();
    if (isMore(all)) return { ask: all };
    begun();
    hasBegun = true;
    return { letGo };
  } finally {
    if (!hasBegun) {
      clearMarker();
      letGo();
    }
    freeQueue?.();
  }
}

/** What the exits need of the app. */
export type ExitPorts = {
  /** The name of the database. */
  name: string;
  transport: Transport;
  /** The channel of this tab, on which the others hear that all is deleted. */
  channel: BroadcastChannel | null;
  /** Closes this tab's connection to the database. */
  close: () => void;
  /** Takes note that the session is over, so that an answer still on its way is void. */
  ended: () => void;
};

/** Sends the sign-out once. */
const ask = (transport: Transport): Promise<Reply> =>
  within(ANSWER, transport.send({ method: 'POST', path: '/api/auth/signout' })).catch(
    (): Reply => ({ kind: 'offline' }),
  );

/** Ends the session on the server, and says whether it is over there. */
async function endSession({ transport, ended }: ExitPorts): Promise<boolean> {
  let reply = await ask(transport);
  // Another request of this phone was changing the session. It is done by now.
  if (reply.kind === 'problem' && reply.status === 409) reply = await ask(transport);
  const isOver = reply.kind === 'ok' || (reply.kind === 'problem' && reply.status === 401);
  if (isOver) ended();
  return isOver;
}

/**
 * Signs the phone out: it ends the session, then deletes everything. The marker is there already, so that
 * an app that is stopped in the middle finishes at its next start.
 *
 * @returns Whether the server knows. The marker stays until it does and the phone is clean; `unfinished`
 *   says that the phone cannot remember that something is left to do, so the person has to.
 */
export async function leavePhone(p: ExitPorts): Promise<'online' | 'offline' | 'unfinished'> {
  // A round that hangs is not waited for: nothing it brings can be stored once the database is closed.
  const letGo = await lockWithin(SYNC_LOCK, ROUND);
  try {
    const isOver = await endSession(p);
    p.close();
    const failed = await wipePhone(p.name, p.channel);
    if (isOver && !failed.includes('database')) clearMarker();
    // The wipe has made room for it on a phone that was full.
    else if (!setMarker()) return 'unfinished';
    return isOver ? 'online' : 'offline';
  } finally {
    letGo?.();
  }
}

/**
 * Finishes a sign-out that was begun, before the database is opened. Only one tab does it, and it looks
 * again whether there is still one to finish: by then somebody else may have signed in.
 */
export async function finishLeaving(p: ExitPorts): Promise<'none' | 'done' | 'waiting'> {
  if (!(await isCertain())) return 'none';
  const letGo = await lockWithin(SYNC_LOCK, OTHER);
  if (letGo === null) return 'waiting';
  try {
    if (!hasMarker()) return 'none';
    const failed = await wipePhone(p.name, p.channel);
    if (!(await endSession(p)) || failed.includes('database')) return 'waiting';
    clearMarker();
    return 'done';
  } finally {
    letGo();
  }
}
