import { peekTag } from '../db/peek';
import { OUTBOX_LOCK, SYNC_LOCK, type Reply, type Transport } from '../sync';
import { isHeld, lockWithin, type Limit } from './lock';
import {
  clearMarker,
  hasMarker,
  isFromElsewhere,
  isGone,
  marker,
  setMarker,
  wipePhone,
  within,
} from './wipe';

/** How long a sign-out waits for a round that is under way, and for the server. */
const ROUND = 5_000;
const ANSWER = 8_000;
/** How often it asks the server at the most, when something comes between. */
const ASKS = 3;
/** How long it waits for a change of the queue that is under way in another tab, and for another sign-out. */
const QUEUE = 5_000;
const TURN = 1_000;
/** How long to wait for another tab that finishes a sign-out, or in which somebody is coming in. */
const OTHER = 40_000;

/**
 * The lock of the tab that signs the phone out. The browser gives locks out in one place, so another tab
 * sees it at once; what one tab writes in localStorage may reach another one late.
 */
const LEAVING = 'pitchkin-leaving';

/** For how long a tab that has heard of a sign-out elsewhere may think better of it; mostly it takes 50 ms. */
const SECOND_THOUGHT = 500;

/** How many changes a sign-out deletes that were not sent. */
export type Loss = { waiting: number; blocked: number };

/** Says whether a sign-out has begun in any tab, for one who holds the lock of the queue. */
export const isLeaving = async (): Promise<boolean> => hasMarker() || (await isHeld(LEAVING));

/**
 * Says whether a sign-out is meant to be finished. While another tab still counts what would be lost, the
 * person may have to be asked again, so this waits for its turn at the queue before it looks. A tab that woke
 * late sets its marker before it can know that somebody else has finished, and takes it back a moment later.
 */
export async function isCertain(limit: Limit): Promise<boolean> {
  if (isFromElsewhere()) await new Promise<void>((done) => limit(SECOND_THOUGHT, done));
  if (!hasMarker()) return false;
  const letGo = await lockWithin(OUTBOX_LOCK, QUEUE, limit);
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
 * @param limit Ends the wait for the other tabs.
 * @returns What lets another sign-out begin, or the count that the person does not know of yet; null when
 *   another tab is at it.
 */
export async function beginLeaving(
  known: Loss,
  count: () => Promise<Loss>,
  begun: () => void,
  limit: Limit,
): Promise<{ letGo: () => void } | { ask: Loss } | null> {
  const isMore = ({ waiting, blocked }: Loss): boolean =>
    waiting + blocked > known.waiting + known.blocked;
  // Most of the time this is enough, and then nothing has to be taken back.
  const first = await count();
  if (isMore(first)) return { ask: first };
  const letGo = await lockWithin(LEAVING, TURN, limit);
  if (letGo === null || hasMarker()) {
    letGo?.();
    return null;
  }
  setMarker();
  const freeQueue = await lockWithin(OUTBOX_LOCK, QUEUE, limit);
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
  /** Ends the requests of this page that were sent for the session that is over. */
  drop: () => void;
  /** The channel of this tab, on which the others hear that all is deleted. */
  channel: BroadcastChannel | null;
  /** Closes this tab's connection to the database. */
  close: () => void;
  /** Takes note that the session is over, so that an answer still on its way is void. */
  ended: () => void;
  /** Ends what takes too long. */
  limit: Limit;
};

/** Sends the sign-out once. One that is given up is ended: a late answer would empty the phone of the next person. */
const ask = ({ transport, drop, limit }: ExitPorts): Promise<Reply> =>
  within(ANSWER, transport.send({ method: 'POST', path: '/api/auth/signout' }), limit).catch(
    (): Reply => {
      drop();
      return { kind: 'offline' };
    },
  );

/**
 * Ends the session on the server.
 *
 * @returns Whether it is over there; `others` when another tab has seen to that, and somebody else may be here.
 */
async function endSession(p: ExitPorts): Promise<'over' | 'open' | 'others'> {
  let reply = await ask(p);
  let wasBusy = false;
  for (let asked = 1; ; asked += 1) {
    const isEnded = reply.kind === 'ended';
    // Another tab said that the session is over. Only while the marker is there can nobody have come in since,
    // whom one more request would sign out.
    if (isEnded && !hasMarker()) return 'others';
    // Or another request of this phone was changing the session. It is done by the next time.
    const isBusy = reply.kind === 'problem' && reply.status === 409;
    if (asked === ASKS || !(isEnded || (isBusy && !wasBusy))) break;
    wasBusy ||= isBusy;
    reply = await ask(p);
  }
  if (reply.kind !== 'ok' && !(reply.kind === 'problem' && reply.status === 401)) return 'open';
  p.ended();
  return 'over';
}

/**
 * Signs the phone out: it ends the session, then deletes everything. The marker is there already, so that
 * an app that is stopped in the middle finishes at its next start.
 *
 * @returns Whether the server knows. The marker stays until it does and the phone is clean; `unfinished`
 *   says that the phone cannot remember that something is left to do, so the person has to.
 */
export async function leavePhone(p: ExitPorts): Promise<'online' | 'offline' | 'unfinished'> {
  const begun = marker();
  // A round that hangs is not waited for: nothing it brings can be stored once the database is closed.
  const letGo = await lockWithin(SYNC_LOCK, ROUND, p.limit);
  try {
    const end = await endSession(p);
    p.close();
    // What is on the phone by now may be somebody else's.
    if (end === 'others') return 'online';
    const isOver = end === 'over';
    const left = await wipePhone(p.name, { own: p.channel, begun, limit: p.limit });
    if (isOver && left.length === 0) clearMarker();
    // The wipe has made room for it on a phone that was full.
    else if (!setMarker()) return 'unfinished';
    return isOver ? 'online' : 'offline';
  } finally {
    letGo?.();
  }
}

/**
 * Empties a phone that was signed out from elsewhere. The session is over, so nobody is told. The marker comes
 * first: an app that is stopped in the middle finishes at its next start, and no tab takes a new change.
 *
 * A page may stand still at any point, also before it hears the answer, and somebody else may have come in by
 * the time it goes on. The store says who is here, so nothing is done when that is another device than the one
 * of which the server spoke. A device that was signed out never comes back: who signs in after it is a new one.
 *
 * What the person made goes under the lock of the sync. Whoever finishes a sign-out or comes in needs it too,
 * so the last look at the store and the marker still holds when the database goes. A sign-up that is under way
 * ends before that look, and keeps its recovery codes, which are shown only once.
 *
 * A page that hears the answer late may be the last one to hear of a sign-out that another tab has finished.
 * Nobody is stored then, but somebody may be about to come in, whose page would end by the word and the delete.
 *
 * @param p.told The marker under which another tab said that it empties the phone; null when none did.
 * @param tag The device of which the server spoke. When it is not known, whoever is here is meant.
 */
export async function emptyPhone(
  p: Pick<ExitPorts, 'name' | 'channel' | 'limit'> & { told: () => string | null },
  tag: string | null,
): Promise<void> {
  const isMine = !hasMarker();
  setMarker('elsewhere');
  const mark = marker();
  /** Says whether the phone is somebody else's by now, or anybody's, and leaves it to them. */
  const isOthers = async (): Promise<boolean> => {
    const now = tag === null ? null : await peekTag(p.name);
    const told = p.told();
    // Under the marker that is ours too it is the same sign-out, and the other tab may have been stopped in it.
    const isDone = told !== null && told !== mark;
    if (!isDone && (now === null || now === tag)) return false;
    if (isMine && !isGone(mark)) clearMarker();
    return true;
  };
  // At once, so that the marker of a page that comes late does not keep them from typing.
  if (await isOthers()) return;
  let isLeft = false;
  let letGo: (() => void) | null = null;
  try {
    const left = await wipePhone(p.name, {
      own: p.channel,
      why: 'revoked',
      limit: p.limit,
      mark,
      turn: async () => {
        letGo = await lockWithin(SYNC_LOCK, OTHER, p.limit);
        isLeft = await isOthers();
        return !isLeft;
      },
    });
    // The marker that is here now belongs to somebody else.
    if (isLeft || isGone(mark)) return;
    if (left.length === 0) clearMarker();
    // The wipe has made room for it on a phone that was full.
    else setMarker('elsewhere');
  } finally {
    (letGo as (() => void) | null)?.();
  }
}

/**
 * Finishes a sign-out that was begun, before the database is opened. Only one tab does it, and it looks
 * again whether there is still one to finish: by then somebody else may have signed in.
 *
 * @returns `offline` when it has to wait for the server, and `other_tab` when something on the phone could
 *   not be deleted, which another tab holds as a rule.
 */
export async function finishLeaving(
  p: ExitPorts,
): Promise<'none' | 'done' | 'offline' | 'other_tab'> {
  if (!hasMarker()) return 'none';
  // A screen may read the settings already. That would open the database in the middle of a wipe, here or in
  // the tab that is at it, and the page would end with it.
  p.close();
  if (!(await isCertain(p.limit))) return 'none';
  const letGo = await lockWithin(SYNC_LOCK, OTHER, p.limit);
  if (letGo === null) return 'other_tab';
  try {
    if (!hasMarker()) return 'none';
    const left = await wipePhone(p.name, { own: p.channel, limit: p.limit });
    const end = await endSession(p);
    if (end === 'open') return 'offline';
    if (end === 'others') return 'none';
    if (left.length > 0) return 'other_tab';
    clearMarker();
    return 'done';
  } finally {
    letGo();
  }
}
