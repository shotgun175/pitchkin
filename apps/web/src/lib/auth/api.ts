import {
  ERROR_STATUS,
  isObject,
  type ErrorCode,
  type RejectReason,
  type SessionReply,
} from '@pitchkin/engine';
import type { App } from '../app/app.svelte';
import { httpTransport } from '../sync';
import type { CodesSettings } from './codes';

/** The one way in, as the app gives it; a screen may bind the changes to it that the person gives up. */
export type Enter = App['enter'];
/** What everything here needs of the app that can change who is here. */
export type Way = {
  enter: Enter;
  /** Finishes a sign-out that waits for the network; false when that cannot be done now. */
  finishSignOut: App['finishSignOut'];
  /** Gives the settings of now: after a sign-out the app has others. */
  settings: () => CodesSettings;
};
/**
 * Says whether somebody new can come in. It is asked before anything else, because until then the server
 * takes this phone for the one of the last person, and the app has no store to keep anything in.
 */
export const isFree = (way: Pick<Way, 'finishSignOut'>): Promise<boolean> =>
  way.finishSignOut().catch(() => false);
/** Why a request to our own API did not work; `signing_out` is the app's own word for a sign-out that waits. */
export type Trouble = ErrorCode | 'offline' | 'blocked' | 'signing_out';
/** A request that did not work; `retryAfter` is in seconds, and `reason` belongs to `rejected`. */
export type Refusal = {
  ok: false;
  code: Trouble;
  retryAfter: number | null;
  reason: RejectReason | null;
};
/** The answer to a request. */
export type Api<T> = { ok: true; body: T } | Refusal;

/** How long a request may take, as for a round of the sync. */
const PATIENCE = 30_000;

/** The sync's way to the server. It alone repeats a request, and only one that uses nothing up. */
const transport = httpTransport(
  (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(PATIENCE) }),
  '',
);

/** Makes the refusal for a code. */
export const refusal = (code: Trouble): Refusal => ({
  ok: false,
  code,
  retryAfter: null,
  reason: null,
});

const isCode = (code: string): code is ErrorCode => Object.hasOwn(ERROR_STATUS, code);

/** Sends one request to our own API. It never throws. */
export async function call<T>(
  method: 'POST' | 'PUT' | 'DELETE',
  path: `/api/${string}`,
  body?: unknown,
): Promise<Api<T>> {
  const reply = await transport.send(
    body === undefined ? { method, path } : { method, path, body },
  );
  if (reply.kind === 'ok') return { ok: true, body: reply.body as T };
  if (reply.kind !== 'problem') return refusal(reply.kind);
  const { code, retryAfter, details } = reply;
  const reason = isObject(details) ? details['reason'] : null;
  return {
    ok: false,
    // Of a code that this version does not know nobody can say what the server did.
    code: isCode(code) ? code : 'internal',
    retryAfter,
    reason: typeof reason === 'string' ? (reason as RejectReason) : null,
  };
}

/**
 * Says whether nobody knows if a request did its work, after it was sent. The app goes by the same codes
 * when it decides whether it is still open who is here, and a test holds the two together.
 */
export const isLost = (code: Trouble): boolean =>
  ['offline', 'blocked', 'internal', 'quota_exhausted'].includes(code);

/**
 * Sends the one request that can change who is here through the app's one way in. It gives the answer of
 * the server also when the phone could not store who came: it is true, and it may hold recovery codes that
 * nobody can show a second time.
 *
 * @param enter The app's way in.
 * @param ask Sends the request. What it does before that may throw; then nothing was sent.
 * @returns The answer, or a refusal that is not a lost one when the request never left the phone.
 */
export async function askInside<T extends SessionReply>(
  enter: Enter,
  ask: () => Promise<Api<T>>,
): Promise<Api<T>> {
  const heard: { answer?: Api<T> } = {};
  let isAsked = false;
  // `busy` says that nothing was sent, which nobody knows any more once the question was asked.
  const unheard = (code: Trouble): Refusal => refusal(isAsked ? 'offline' : code);
  try {
    const answer = await enter(async () => {
      isAsked = true;
      heard.answer = await ask().catch(() => refusal('busy'));
      return heard.answer;
    });
    // Without a question the app has refused by itself.
    return heard.answer ?? unheard(answer.ok ? 'busy' : answer.code);
  } catch {
    return heard.answer ?? unheard('busy');
  }
}
