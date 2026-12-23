import { describe, expect, it } from 'vitest';
import { MemoryLock, MemoryStore } from '../../../src/lib/sync/memory-store';
import { storeContract } from './store-contract';
import { G, local } from './helpers/make';

storeContract(() => {
  const store = new MemoryStore();
  return Promise.resolve({ store, reopen: () => Promise.resolve(new MemoryStore(store.dump())) });
});

describe('the store in memory', () => {
  it('refuses what JSON cannot hold, and stays as it was', async () => {
    const store = new MemoryStore();
    const before = store.dump();
    const group = { ...local(G), cursor: 1n as unknown as number };
    await expect(store.commit({ meta: { nextAt: 5 }, groups: [group] })).rejects.toThrow();
    expect(store.dump()).toBe(before);
  });
});

describe('the lock in memory', () => {
  it('lets one holder in at a time, in the order they came', async () => {
    const lock = new MemoryLock();
    const seen: string[] = [];
    const work = (name: string) => async (): Promise<string> => {
      seen.push(`${name} in`);
      await Promise.resolve();
      seen.push(`${name} out`);
      return name;
    };
    const both = [lock.run('a', work('one')), lock.run('a', work('two'))];
    expect(await Promise.all(both)).toEqual(['one', 'two']);
    expect(seen).toEqual(['one in', 'one out', 'two in', 'two out']);
  });

  it('says that a name is taken, and not another one', async () => {
    const lock = new MemoryLock();
    await lock.run('a', async () => {
      expect(await lock.run('a', () => Promise.resolve(1), { ifFree: true })).toBe('taken');
      expect(await lock.run('b', () => Promise.resolve(2), { ifFree: true })).toBe(2);
    });
    expect(await lock.run('a', () => Promise.resolve(3), { ifFree: true })).toBe(3);
  });

  it('lets go of a name when the work throws', async () => {
    const lock = new MemoryLock();
    await expect(lock.run('a', () => Promise.reject(new Error('stop')))).rejects.toThrow('stop');
    expect(await lock.run('a', () => Promise.resolve(1), { ifFree: true })).toBe(1);
  });
});
