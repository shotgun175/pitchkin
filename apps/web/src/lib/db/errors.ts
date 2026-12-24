// The service worker reads a setting through this folder, so nothing here loads Dexie.
import type { PitchkinDb } from './schema';

/** What a browser says when the connection is not there anymore. */
const LOST_NAMES: ReadonlySet<unknown> = new Set([
  'DatabaseClosedError',
  'InvalidStateError',
  'AbortError',
]);

/** Says whether an error means that the connection is gone, and not that the question was wrong. */
function isLost(error: unknown): boolean {
  if (!(error instanceof Error) && !(error instanceof DOMException)) return false;
  const { name, message } = error;
  return LOST_NAMES.has(name) || (name === 'UnknownError' && /connection|lost/i.test(message));
}

/** Says whether an error means that the phone has no room left. Dexie may put the browser's own inside another. */
export function isFullError(error: unknown): boolean {
  const { name, inner, failures } = (error ?? {}) as {
    name?: unknown;
    inner?: unknown;
    failures?: unknown;
  };
  if (name === 'QuotaExceededError') return true;
  if (Array.isArray(failures) && failures.some(isFullError)) return true;
  return inner !== undefined && inner !== error && isFullError(inner);
}

/**
 * Asks the database, and once more over a new connection when the browser dropped the one there was, as an
 * iPhone does to an app that was away. It is for reads only: nobody knows whether a change landed.
 *
 * @param db The connection.
 * @param question Reads something.
 * @param isInside Whether it is a part of a transaction, of which only the whole can be asked again.
 */
export async function askTwice<T>(
  db: PitchkinDb,
  question: () => PromiseLike<T>,
  isInside = false,
): Promise<T> {
  try {
    return await question();
  } catch (error) {
    if (isInside || db.isOver || !isLost(error)) throw error;
    db.close({ disableAutoOpen: false });
    return question();
  }
}
