import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { takeFolder } from '../lib/folder-lock.mjs';
import * as keeper from '../lib/keeper.mjs';

vi.mock('../lib/keeper.mjs', { spy: true });

let folder = '';
let lock = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'pitchkin lock '));
  lock = join(folder, 'state', 'lock');
});
afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

/** The number of a process that has ended. */
const deadPid = async (): Promise<number> => {
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise((done) => child.once('close', done));
  return child.pid ?? 0;
};
/** Writes what a process left behind that did not let go. */
const leave = (pid: number | string): void => {
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, String(pid)), '');
};

describe('a folder that one process holds', () => {
  it('is refused to others until it is let go, and names who has it', async () => {
    const first = await takeFolder(lock);
    expect(readdirSync(lock)).toEqual([String(process.pid)]);
    expect(await takeFolder(lock)).toEqual({ holder: process.pid });
    if ('holder' in first) throw new Error('not taken');
    await first.release();
    // Nothing else stays beside it, of the one that was refused either.
    expect(readdirSync(join(folder, 'state'))).toEqual([]);
    expect(await takeFolder(lock)).toHaveProperty('release');
  });

  it('is taken over from a process that is gone, or when it names nobody', async () => {
    for (const left of [await deadPid(), 'not a number']) {
      leave(left);
      const taken = await takeFolder(lock);
      expect(await takeFolder(lock)).toEqual({ holder: process.pid });
      if ('holder' in taken) throw new Error('not taken');
      await taken.release();
      expect(readdirSync(join(folder, 'state'))).toEqual([]);
    }
    mkdirSync(lock);
    expect(await takeFolder(lock)).toHaveProperty('release');
    expect(await takeFolder(lock)).toEqual({ holder: process.pid });
  });

  it('is taken over again when the one that took it over is gone too', async () => {
    leave(await deadPid());
    const next = join(lock, 'next');
    mkdirSync(next);
    writeFileSync(join(next, String(await deadPid())), '');
    const taken = await takeFolder(lock);
    expect(await takeFolder(lock)).toEqual({ holder: process.pid });
    if ('holder' in taken) throw new Error('not taken');
    await taken.release();
    expect(readdirSync(join(folder, 'state'))).toEqual([]);
  });

  it('is given back when somebody else took the first folder meanwhile', async () => {
    leave(4711);
    // Gone at the first look; at the second one, a process that is going has that folder.
    vi.mocked(keeper.isAlive).mockReturnValueOnce(false).mockReturnValue(true);
    try {
      expect(await takeFolder(lock)).toEqual({ holder: 4711 });
    } finally {
      vi.mocked(keeper.isAlive).mockReset();
    }
    expect(readdirSync(lock)).toEqual(['4711']);
    expect(readdirSync(join(folder, 'state'))).toEqual(['lock']);
  });

  it('is not let go by one that no longer has it', async () => {
    const taken = await takeFolder(lock);
    if ('holder' in taken) throw new Error('not taken');
    rmSync(lock, { recursive: true });
    leave(1);
    await taken.release();
    expect(readdirSync(lock)).toEqual(['1']);
  });

  it('says so when there is no place for it', async () => {
    writeFileSync(join(folder, 'state'), 'a file');
    await expect(takeFolder(lock)).rejects.toThrow();
  });

  it.each(['free', 'left by one that is gone'])(
    'goes to exactly one of those that ask at the same moment when it is %s',
    async (how) => {
      if (how !== 'free') leave(await deadPid());
      const file = join(folder, 'taker.mjs');
      const url = new URL('../lib/folder-lock.mjs', import.meta.url).href;
      writeFileSync(
        file,
        `import { takeFolder } from ${JSON.stringify(url)};
         console.log('ready');
         process.stdin.once('data', async () => {
           console.log('holder' in (await takeFolder(${JSON.stringify(lock)})) ? 'refused' : 'taken');
         });
         process.stdin.once('end', () => process.exit(0));`,
      );
      const takers = Array.from({ length: 4 }, () => {
        const child = spawn(process.execPath, [file], { stdio: ['pipe', 'pipe', 'inherit'] });
        const taker = { child, out: '', ended: new Promise((done) => child.once('close', done)) };
        child.stdout.setEncoding('utf8').on('data', (text: string) => (taker.out += text));
        return taker;
      });
      const all = async (pattern: RegExp): Promise<void> => {
        while (!takers.every(({ out }) => pattern.test(out)))
          await new Promise((done) => setTimeout(done, 10));
      };
      await all(/ready/);
      for (const { child } of takers) child.stdin.write('go');
      // They stay until all have asked: one that is gone could be followed by another, rightly.
      await all(/refused|taken/);
      for (const { child } of takers) child.stdin.end();
      await Promise.all(takers.map(({ ended }) => ended));
      expect(takers.filter(({ out }) => out.includes('taken'))).toHaveLength(1);
      // Those that lost the race left nothing beside it.
      expect(readdirSync(join(folder, 'state'))).toEqual(['lock']);
    },
  );
});
