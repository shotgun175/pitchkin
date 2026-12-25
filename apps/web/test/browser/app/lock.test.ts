import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasLocks, isHeld, lockWithin, shareLock, webLock } from '../../../src/lib/app/lock';
import { closeFrames, openFrame } from '../frame';

let n = 0;
/** A name no other test uses. */
const newName = (): string => `lock-${(n += 1)}`;
/** Holds a lock until it is told to let go. */
function hold(name: string): { ended: Promise<unknown>; letGo: () => void } {
  let letGo = (): void => undefined;
  const ended = webLock.run(name, () => new Promise<void>((done) => (letGo = done)));
  return { ended, letGo: () => letGo() };
}

afterEach(closeFrames);

describe('the lock between tabs', () => {
  it('lets a second holder wait for the end of the first', async () => {
    const name = newName();
    const seen: string[] = [];
    const first = hold(name);
    await vi.waitFor(async () => expect(await isHeld(name)).toBe(true));
    const second = webLock.run(name, () => {
      seen.push('second');
      return Promise.resolve(2);
    });
    await new Promise((done) => setTimeout(done, 30));
    expect(seen).toEqual([]);
    first.letGo();
    expect(await second).toBe(2);
    expect(await isHeld(name)).toBe(false);
  });

  it('answers at once when it is taken and nobody wants to wait', async () => {
    const name = newName();
    const first = hold(name);
    const work = vi.fn(() => Promise.resolve(1));
    await vi.waitFor(async () => expect(await isHeld(name)).toBe(true));
    expect(await webLock.run(name, work, { ifFree: true })).toBe('taken');
    expect(work).not.toHaveBeenCalled();
    first.letGo();
    await first.ended;
    expect(await webLock.run(name, work, { ifFree: true })).toBe(1);
  });

  it('is let go of by a throw', async () => {
    const name = newName();
    await expect(webLock.run(name, () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(await webLock.run(name, () => Promise.resolve(1), { ifFree: true })).toBe(1);
  });

  it('holds between two pages, and goes with the page that had it', async () => {
    const name = newName();
    const [a, b] = [await openFrame(), await openFrame()];
    let isIn = false;
    void a.navigator.locks.request(name, () => {
      isIn = true;
      return new Promise(() => undefined);
    });
    await vi.waitFor(() => expect(isIn).toBe(true));
    const taken = await b.navigator.locks.request(
      name,
      { ifAvailable: true },
      (lock) => lock === null,
    );
    expect(taken).toBe(true);
    expect(await webLock.run(name, () => Promise.resolve(1), { ifFree: true })).toBe('taken');
    a.frameElement?.remove();
    expect(await webLock.run(name, () => Promise.resolve(1))).toBe(1);
  });

  it('is given within a time, or not at all', async () => {
    const name = newName();
    const first = hold(name);
    await vi.waitFor(async () => expect(await isHeld(name)).toBe(true));
    expect(await lockWithin(name, 50)).toBeNull();
    const waiting = lockWithin(name, 5_000);
    first.letGo();
    const letGo = await waiting;
    expect(letGo).not.toBeNull();
    expect(await isHeld(name)).toBe(true);
    letGo?.();
    await vi.waitFor(async () => expect(await isHeld(name)).toBe(false));
  });

  it('is shared by whoever only holds something up, and free once all have let go', async () => {
    const name = newName();
    const tryIt = (): Promise<unknown> =>
      webLock.run(name, () => Promise.resolve(1), { ifFree: true });
    const [one, two] = [shareLock(name), shareLock(name)];
    await vi.waitFor(async () => expect(await tryIt()).toBe('taken'));
    await one();
    expect(await tryIt()).toBe('taken');
    // Free as soon as it says so, and not a moment later.
    await two();
    expect(await tryIt()).toBe(1);
  });

  it('is free again however soon a sharer lets go', async () => {
    // The browser may give the lock in the same moment, and that takes a chance or two to happen.
    for (let round = 0; round < 60; round += 1) {
      const name = newName();
      const letGo = shareLock(name);
      if (round % 3 > 0) await new Promise((done) => setTimeout(done, (round % 3) / 2));
      await letGo();
      expect(await isHeld(name), `round ${round}`).toBe(false);
    }
  });

  it('is not taken by a sharer who let go before the turn came', async () => {
    const name = newName();
    const first = hold(name);
    await vi.waitFor(async () => expect(await isHeld(name)).toBe(true));
    await shareLock(name)();
    first.letGo();
    await first.ended;
    expect(await webLock.run(name, () => Promise.resolve(1), { ifFree: true })).toBe(1);
  });

  it('runs nothing in a browser that has no locks', async () => {
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    try {
      expect(hasLocks()).toBe(false);
      const work = vi.fn(() => Promise.resolve(1));
      await expect(webLock.run('any', work)).rejects.toThrow('no_locks');
      await expect(webLock.run('any', work, { ifFree: true })).rejects.toThrow('no_locks');
      expect(await lockWithin('any', 10)).toBeNull();
      expect(work).not.toHaveBeenCalled();
      await shareLock('any')();
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
    expect(hasLocks()).toBe(true);
  });
});
