// The one way from this page to our own server.
import { httpTransport, type Reply, type Transport } from '../sync';

/** How long a request may take, because a round lets nobody else start one until it has ended. */
const PATIENCE = 30_000;

/** Sends a request to our own server. The app takes note of the answers to its own. */
export const server: Transport = httpTransport(
  (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(PATIENCE) }),
  '',
);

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
