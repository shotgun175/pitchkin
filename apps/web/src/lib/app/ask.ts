// The one way from this page to our own server.
import { httpTransport, type FetchFn, type Reply, type Transport } from '../sync';
import { realLimit, type Limit } from './lock';

/** How long a request may take, because a round lets nobody else start one until it has ended. */
const PATIENCE = 30_000;

/** The way to our own server. */
export type Server = Transport & {
  /**
   * Ends the requests that were sent for a session that is over; they come back as `ended`. The answer to such a
   * one may tell the browser to delete the cookie and all that the app stores. The browser does so whenever it
   * arrives, also after somebody else has come in, and nothing but the end of the request keeps it from that.
   */
  drop: () => void;
};

/** The routes that need no session. Their answers never empty the phone, and a test holds them to the server's. */
const OPEN: ReadonlySet<string> = new Set([
  '/api/join/peek',
  '/api/join',
  '/api/invites/check',
  '/api/auth/signin',
  '/api/auth/signup',
  '/api/auth/recovery',
  '/api/auth/reset',
  '/api/auth/pwned-range',
]);
/** What a passkey is for when nobody has to be signed in. */
const OPEN_PURPOSES: readonly unknown[] = ['signin', 'signup'];

/**
 * Says whether a request needs no session. It goes on when a session ends: it may be the one that lets the next
 * person in, and the word that the last one is gone may come after it has left.
 */
export function needsNobody({ path, body }: Parameters<Transport['send']>[0]): boolean {
  if (!path.startsWith('/api/auth/passkey/')) return OPEN.has(path);
  return OPEN_PURPOSES.includes((body as { purpose?: unknown } | undefined)?.purpose);
}

/** What the server needs of the browser. */
type SignalFetch = (
  url: string,
  init: Parameters<FetchFn>[1] & { signal: AbortSignal },
) => ReturnType<FetchFn>;

/** Makes the way to our server; each request may take so long and no longer. */
export function serverBy(fetchFn: SignalFetch, limit: Limit = realLimit): Server {
  const underWay = new Set<() => void>();
  return {
    drop: () => {
      for (const end of underWay) end();
    },
    send: async (r) => {
      const over = new AbortController();
      let isDropped = false;
      const end = (): void => {
        isDropped = true;
        over.abort();
      };
      if (!needsNobody(r)) underWay.add(end);
      const inTime = limit(PATIENCE, () => over.abort());
      try {
        const { signal } = over;
        const reply = await httpTransport(
          (url, init) => fetchFn(url, { ...init, signal }),
          '',
        ).send(r);
        return isDropped && reply.kind === 'offline' ? { kind: 'ended' } : reply;
      } finally {
        inTime();
        underWay.delete(end);
      }
    },
  };
}

/** Sends a request to our own server. The app takes note of the answers to its own. */
export const server: Server = serverBy((url, init) => fetch(url, init));

/** Is called when a request leaves, and gives what hears the answer. */
type Watcher = () => (reply: Reply) => void;
const watchers = new Set<Watcher>();

/**
 * Has the app hear the answers to what the screens ask, until the function that it gives is called: the
 * server says only once that the phone was signed out from elsewhere, to whoever asks first.
 */
export function watchScreens(watcher: Watcher): () => void {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}

/** Sends a request for a screen. */
export const askForScreen: Transport['send'] = async (r) => {
  const hearers = [...watchers].map((leaves) => leaves());
  const reply = await server.send(r);
  for (const hear of hearers) hear(reply);
  return reply;
};
