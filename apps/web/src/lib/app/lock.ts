import type { Lock } from '../sync';

/** Says whether this browser can keep two tabs from doing one thing at once. */
export const hasLocks = (): boolean => (navigator.locks as LockManager | undefined) !== undefined;

/** Says whether somebody holds a name now, in any tab. */
export async function isHeld(name: string): Promise<boolean> {
  const { held = [] } = await navigator.locks.query();
  return held.some((lock) => lock.name === name);
}

/**
 * The lock between the tabs of one phone. Where the browser has none it runs nothing at all: two tabs that
 * sync beside each other could send the bills of one person under the name of another.
 */
export const webLock: Lock = {
  async run<T>(
    name: string,
    fn: () => Promise<T>,
    o: { ifFree?: boolean } = {},
  ): Promise<T | 'taken'> {
    if (!hasLocks()) throw new Error('no_locks');
    const work = async (lock: unknown): Promise<T | 'taken'> => (lock === null ? 'taken' : fn());
    return (await navigator.locks.request(name, { ifAvailable: o.ifFree === true }, work)) as
      T | 'taken';
  },
};

/** Calls a function when something has taken too long, and gives what takes that back. */
export type Limit = (ms: number, fn: () => void) => () => void;
/** The limit by the time that really passes. */
export const realLimit: Limit = (ms, fn) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

/** Takes a name for as long as the caller wants, and gives what lets go of it; null when it was not free in time. */
export function lockWithin(
  name: string,
  ms: number,
  limit: Limit = realLimit,
): Promise<(() => void) | null> {
  if (!hasLocks()) return Promise.resolve(null);
  return new Promise((done) => {
    const patience = new AbortController();
    const inTime = limit(ms, () => patience.abort());
    navigator.locks
      .request(name, { signal: patience.signal }, () => {
        inTime();
        return new Promise<void>((letGo) => done(() => letGo()));
      })
      .catch(() => done(null));
  });
}

/** Takes a name beside everybody who shares it, and gives what lets go of it, which settles when it is free. */
export function shareLock(name: string): () => Promise<void> {
  if (!hasLocks()) return () => Promise.resolve();
  const patience = new AbortController();
  let letGo = (): void => undefined;
  const isOver = navigator.locks
    .request(name, { mode: 'shared', signal: patience.signal }, () => {
      return new Promise<void>((done) => (letGo = done));
    })
    // It was let go of before its turn had come. The browser may have given it in the same moment, and takes
    // that back only then; it answers a question about the locks after that.
    .catch(async () => void (await navigator.locks.query()))
    .catch(() => undefined);
  return () => {
    patience.abort();
    letGo();
    return isOver;
  };
}
