export type { LocalStore } from './types';

/** Runs work that only one holder of a name may do at a time, in any tab of this phone. */
export interface Lock {
  /** Waits for the name; with `ifFree` it answers 'taken' instead of waiting. A throw lets go of it. */
  run<T>(name: string, fn: () => Promise<T>, o?: { ifFree?: boolean }): Promise<T | 'taken'>;
}

/** The lock a round of the sync holds. */
export const SYNC_LOCK = 'pitchkin-sync';
/** The lock of whoever reads the outbox to change it: `enqueue`, `dropQueued`, `retry` and the sync. */
export const OUTBOX_LOCK = 'pitchkin-outbox';

/** What came back for a request. */
export type Reply =
  | { kind: 'ok'; body: unknown }
  /** An error of our own API; `retryAfter` is in seconds. */
  | {
      kind: 'problem';
      status: number;
      code: string;
      retryAfter: number | null;
      details?: unknown;
    }
  /** An error page that is not ours, such as Cloudflare's. */
  | { kind: 'blocked'; status: number }
  | { kind: 'offline' }
  /** This page ended the request, because the session is over for which it was sent. */
  | { kind: 'ended' };

/** Sends one request to the API. It never throws. */
export interface Transport {
  send(r: { method: string; path: string; body?: unknown }): Promise<Reply>;
}
