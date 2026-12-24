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

/** Takes a name for as long as the caller wants, and gives what lets go of it; null when it was not free in time. */
export function lockWithin(name: string, ms: number): Promise<(() => void) | null> {
  if (!hasLocks()) return Promise.resolve(null);
  return new Promise((done) => {
    const patience = new AbortController();
    const timer = setTimeout(() => patience.abort(), ms);
    navigator.locks
      .request(name, { signal: patience.signal }, () => {
        clearTimeout(timer);
        return new Promise<void>((letGo) => done(() => letGo()));
      })
      .catch(() => done(null));
  });
}
