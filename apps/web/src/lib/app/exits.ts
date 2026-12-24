import { SYNC_LOCK, type Reply, type Transport } from '../sync';
import { lockWithin } from './lock';
import { clearMarker, hasMarker, setMarker, wipePhone, within } from './wipe';

/** How long a sign-out waits for a round that is under way, and for the server. */
const ROUND = 5_000;
const ANSWER = 8_000;
/** How long the start waits for another tab that finishes the sign-out. */
const OTHER = 40_000;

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
 * Signs the phone out: it ends the session, then deletes everything. The marker is set before anything
 * goes, so that an app that is stopped in the middle finishes at its next start.
 *
 * @returns Whether the server knows. The marker stays until it does and the phone is clean.
 */
export async function leavePhone(p: ExitPorts): Promise<'online' | 'offline'> {
  // A round that hangs is not waited for: nothing it brings can be stored once the database is closed.
  const letGo = await lockWithin(SYNC_LOCK, ROUND);
  try {
    setMarker();
    const isOver = await endSession(p);
    p.close();
    const failed = await wipePhone(p.name, p.channel);
    if (isOver && !failed.includes('database')) clearMarker();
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
  if (!hasMarker()) return 'none';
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
