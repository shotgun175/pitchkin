import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearFolder, takeFolder } from '../lib/folder-lock.mjs';

type Taken = Exclude<Awaited<ReturnType<typeof takeFolder>>, { holder: number }>;
type Holder = { pid: number; port: number; word: string };

let folder = '';
let lock = '';
let holds: Taken[] = [];
let servers: Server[] = [];
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'pitchkin lock '));
  lock = join(folder, 'state', 'lock');
  [holds, servers] = [[], []];
});
afterEach(async () => {
  for (const each of holds) await each.release();
  for (const server of servers) await new Promise((done) => server.close(done));
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

/** Takes the lock, which has to work. */
async function take(): Promise<Taken> {
  const taken = await takeFolder(lock);
  if ('holder' in taken) throw new Error(`held by ${taken.holder}`);
  holds.push(taken);
  return taken;
}
/** The number of a process that has ended. */
const deadPid = async (): Promise<number> => {
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise((done) => child.once('close', done));
  return child.pid ?? 0;
};
/** Writes what a process left behind that did not let go. */
const leave = (holder: Holder | string, where = lock): void => {
  mkdirSync(where, { recursive: true });
  const text = typeof holder === 'string' ? holder : JSON.stringify(holder);
  writeFileSync(join(where, 'holder'), text);
};
const read = (): Holder => JSON.parse(readFileSync(join(lock, 'holder'), 'utf8')) as Holder;
/** What is in the folder of the state: the lock and nothing beside it. */
const beside = (): string[] => readdirSync(join(folder, 'state'));
/** A program that answers at a port in its own way. */
async function program(answer: (socket: Socket, nth: number) => void): Promise<number> {
  let nth = 0;
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    answer(socket, (nth += 1));
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as { port: number }).port;
}

describe('a folder that one process holds', () => {
  it('is refused to others until it is let go, and names who has it', async () => {
    const first = await take();
    expect(read().pid).toBe(process.pid);
    expect(await takeFolder(lock)).toEqual({ holder: process.pid });
    await first.release();
    // Nothing else stays beside it, of the one that was refused either.
    expect(beside()).toEqual([]);
    await take();
  });

  it('is taken over from a process that is gone, or when nobody can read it', async () => {
    const pid = await deadPid();
    for (const left of [{ pid, port: 1, word: 'x' }, 'no JSON', 'null', '{"pid":"1"}', '']) {
      leave(left);
      const taken = await take();
      expect(readdirSync(lock)).toEqual(['holder']);
      expect(read().pid).toBe(process.pid);
      await taken.release();
      expect(beside()).toEqual([]);
    }
    mkdirSync(lock);
    await take();
    expect(readdirSync(lock)).toEqual(['holder']);
  });

  // Systems give the number of a process that is gone to another one.
  it('is taken over when another program has the number of the one that is gone', async () => {
    const word = 'the word of the one that is gone';
    const port = await program((socket) => socket.end());
    await new Promise((done) => servers.pop()?.close(done));
    leave({ pid: process.pid, port, word });
    await (await take()).release();
    // The port may be somebody else's by now, too.
    leave({ pid: process.pid, port: await program((socket) => socket.end('hello')), word });
    await (await take()).release();
    leave({ pid: process.pid, port: await program((socket) => socket.end(`${word} `)), word });
    await take();
    expect(readdirSync(lock)).toEqual(['holder']);
  });

  // Before the file "holder", each layer had one named after its process, and every killed run left a layer.
  it('is taken over with all its layers from the time when they piled up', async () => {
    const pid = await deadPid();
    let layer = lock;
    for (let depth = 0; depth < 60; depth += 1, layer = join(layer, 'next')) {
      mkdirSync(layer, { recursive: true });
      // Some of the numbers belong to other programs by now.
      writeFileSync(join(layer, String(depth % 7 === 1 ? process.pid : pid)), '');
    }
    const taken = await take();
    expect(readdirSync(lock)).toEqual(['holder']);
    expect(read().pid).toBe(process.pid);
    expect(beside()).toEqual(['lock']);
    await taken.release();
    expect(beside()).toEqual([]);
  });

  it('is left to one that is there and too busy to answer', async () => {
    const port = await program(() => undefined);
    leave({ pid: process.pid, port, word: 'busy' });
    expect(await takeFolder(lock)).toEqual({ holder: process.pid });
    expect(read().word).toBe('busy');
    // One that is gone is not busy, whoever has its port now.
    leave({ pid: await deadPid(), port, word: 'gone' });
    await take();
    expect(read().pid).toBe(process.pid);
  });

  it('is waited for when its holder is about to go', async () => {
    const first = await take();
    const second = takeFolder(lock);
    await new Promise((done) => setTimeout(done, 200));
    await first.release();
    expect(await second).toHaveProperty('release');
    holds.push((await second) as Taken);
  });

  it('is given back when somebody else took the first folder meanwhile', async () => {
    const word = 'new';
    // At the first look the port has another program, later the new holder.
    const port = await program((socket, nth) => socket.end(nth === 1 ? 'old' : word));
    leave({ pid: process.pid, port, word });
    expect(await takeFolder(lock)).toEqual({ holder: process.pid });
    expect(readdirSync(lock)).toEqual(['holder']);
    expect(beside()).toEqual(['lock']);
  });

  it('is not let go by one that no longer has it', async () => {
    const taken = await take();
    rmSync(lock, { recursive: true });
    const other = { pid: 1, port: 1, word: 'other' };
    leave(other);
    await taken.release();
    expect(read()).toEqual(other);
  });

  it('says so when there is no place for it', async () => {
    writeFileSync(join(folder, 'state'), 'a file');
    await expect(takeFolder(lock)).rejects.toThrow();
  });

  it('is deleted for a process that is gone, but not for another one', async () => {
    const pid = await deadPid();
    leave({ pid, port: 1, word: 'x' });
    await clearFolder(lock, pid + 4);
    expect(beside()).toEqual(['lock']);
    await clearFolder(lock, pid);
    expect(beside()).toEqual([]);
    // Nobody left one, and a folder that is no lock is nobody's business.
    await clearFolder(lock, pid);
    mkdirSync(lock);
    writeFileSync(join(lock, 'mine.txt'), 'x');
    await clearFolder(lock, pid);
    expect(readdirSync(lock)).toEqual(['mine.txt']);
    rmSync(lock, { recursive: true });
    await take();
    await clearFolder(lock, process.pid);
    expect(read().pid).toBe(process.pid);
  });
});

describe('several processes', () => {
  let file = '';
  beforeEach(() => {
    file = join(folder, 'taker.mjs');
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
  });
  type Taker = { child: ChildProcess; out: () => string; ended: Promise<unknown> };
  const start = (): Taker => {
    const child = spawn(process.execPath, [file], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (out += text));
    return { child, out: () => out, ended: new Promise((done) => child.once('close', done)) };
  };
  const says = async (taker: Taker, pattern: RegExp): Promise<void> => {
    while (!pattern.test(taker.out())) await new Promise((done) => setTimeout(done, 5));
  };

  it(
    'leave one layer when 60 of them are killed one after another',
    { timeout: 120_000 },
    async () => {
      for (let killed = 0; killed < 60; killed += 1) {
        const holder = start();
        holder.child.stdin?.write('go');
        await says(holder, /taken|refused/);
        expect(holder.out()).toContain('taken');
        holder.child.kill('SIGKILL');
        await holder.ended;
        expect(readdirSync(lock)).toEqual(['holder']);
      }
      expect(beside()).toEqual(['lock']);
    },
  );

  it.each(['free', 'left by one that is gone'])(
    'that ask at the same moment never both get it when it is %s',
    async (how) => {
      if (how !== 'free') leave({ pid: await deadPid(), port: 1, word: 'x' });
      const takers = Array.from({ length: 4 }, start);
      await Promise.all(takers.map((taker) => says(taker, /ready/)));
      for (const { child } of takers) child.stdin?.write('go');
      // They stay until all have asked: one that is gone could be followed by another, rightly.
      await Promise.all(takers.map((taker) => says(taker, /refused|taken/)));
      expect(takers.filter(({ out }) => out().includes('taken'))).toHaveLength(1);
      expect(readdirSync(lock)).toEqual(['holder']);
      // Those that lost the race left nothing beside it.
      expect(beside()).toEqual(['lock']);
      for (const { child } of takers) child.stdin?.end();
      await Promise.all(takers.map(({ ended }) => ended));
    },
  );
});
