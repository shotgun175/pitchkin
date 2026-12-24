import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readEnvironment } from '../db-seed-meta.mjs';
import { DEV_PORTS, end, endGroup, missing, parts, runParts, startAll } from '../dev.mjs';

/** A server that says which process it is, and starts one more, as wrangler does. */
const SERVER = `
const { spawn } = require('node:child_process');
if (process.argv[2] === 'parent') {
  // On Windows one that is not detached would end with its parent anyway.
  const own = { stdio: 'inherit', windowsHide: true, detached: process.platform === 'win32' };
  const child = spawn(process.execPath, [__filename, 'child'], own);
  console.log('parent ' + process.pid);
}
else console.log('child ' + process.pid);
setInterval(() => {}, 1000);
`;

let folder = '';
let lines: string[] = [];
const print = (line: string): void => void lines.push(line);
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'pitchkin dev '));
  lines = [];
});
afterEach(async () => {
  vi.unstubAllEnvs();
  const survivors = pids().filter(alive);
  await kill(survivors);
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  // They are gone now, but the test that left them has failed.
  expect(survivors).toEqual([]);
});

/** Writes a script and gives what starts it. */
function part(name: string, text: string, ...args: string[]) {
  const file = join(folder, `${name}.cjs`);
  writeFileSync(file, text);
  // Not in the folder itself: Windows deletes none that a process has just worked in.
  return { name, args: [file, ...args], cwd: tmpdir(), env: {} };
}
/** Waits until something holds. */
async function until(holds: () => boolean): Promise<void> {
  while (!holds()) await new Promise((done) => setTimeout(done, 20));
}
/** The processes that said who they are. */
const pids = (): number[] =>
  lines.flatMap((line) => Number(/(?:parent|child) (\d+)$/.exec(line)?.[1] ?? 0) || []);
const alive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Ends processes at once, and waits until they are gone. */
async function kill(those: number[]): Promise<void> {
  for (const pid of those) process.kill(pid, 'SIGKILL');
  await until(() => !those.some(alive));
}

describe('running the servers side by side', () => {
  it('ends both, and what they started, when it is stopped', async () => {
    const all = startAll([part('one', SERVER, 'parent'), part('two', SERVER, 'parent')], print);
    await until(() => pids().length === 4);
    expect(pids().every(alive)).toBe(true);
    all.stop();
    // Being stopped on purpose is no failure.
    expect(await all.done).toBe(0);
    await until(() => !pids().some(alive));
  });

  it('ends the other when one fails, and says which', async () => {
    const all = startAll(
      [part('one', SERVER, 'parent'), part('two', "console.error('no port'); process.exit(4);")],
      print,
    );
    expect(await all.done).toBe(1);
    await until(() => !pids().some(alive));
    expect(lines).toContain('[two] no port');
    expect(lines).toContain('two stopped (exit code 4), so everything stops.');
  });

  it('counts one that simply ends as a failure too', async () => {
    const all = startAll([part('one', ''), part('two', SERVER, 'parent')], print);
    expect(await all.done).toBe(1);
    await until(() => !pids().some(alive));
  });

  it('does not wait for what a server left behind', async () => {
    const text = `${SERVER}\nif (process.argv[2] === 'parent') setTimeout(() => process.exit(5), 1000);`;
    const all = startAll([part('one', text, 'parent'), part('two', SERVER, 'child')], print);
    expect(await all.done).toBe(1);
    expect(lines).toContain('one stopped (exit code 5), so everything stops.');
    // Windows cannot tell any more what a process that is gone had started. Elsewhere nobody is left.
    if (process.platform === 'win32') await kill(pids().filter(alive));
    expect(pids().filter(alive)).toEqual([]);
  });

  it('is done only when everything that the servers started has ended', async () => {
    let ended = 0;
    const slowly = async (child: ChildProcess): Promise<void> => {
      await end(child);
      await new Promise((done) => setTimeout(done, 300));
      ended += 1;
    };
    const list = [part('one', SERVER, 'child'), part('two', SERVER, 'child')];
    const all = startAll(list, print, slowly);
    await until(() => pids().length === 2);
    all.stop();
    expect(await all.done).toBe(0);
    expect(ended).toBe(2);
  });

  it('puts the name of the server before each line it writes', async () => {
    const text = "process.stdout.write('a\\nb'); process.stderr.write('c\\r\\n');";
    await startAll([part('one', text)], print).done;
    expect(lines.filter((line) => line.startsWith('[one]')).sort()).toEqual([
      '[one] a',
      '[one] b',
      '[one] c',
    ]);
  });
});

describe('ending a server', () => {
  /** A server that is gone, and the groups that were ended for it on a system. */
  async function groupsOf(platform: NodeJS.Platform): Promise<number[]> {
    const groups: number[] = [];
    const group = (pid: number): Promise<void> => Promise.resolve(void groups.push(pid));
    const gone = { pid: 7, exitCode: 5, signalCode: null } as unknown as ChildProcess;
    await end(gone, { platform, group });
    return groups;
  }

  it('ends its group also when the server itself is gone, but on Windows, which has none', async () => {
    expect(await groupsOf('linux')).toEqual([7]);
    expect(await groupsOf('darwin')).toEqual([7]);
    expect(await groupsOf('win32')).toEqual([]);
  });
});

describe('ending a group of processes', () => {
  /** A group that ends when it gets one of some signals; without one it stays. */
  function group(...ends: NodeJS.Signals[]) {
    const sent: [number, NodeJS.Signals | 0][] = [];
    let there = true;
    const kill = (pid: number, signal: NodeJS.Signals | 0): true => {
      if (!there) throw new Error('ESRCH');
      sent.push([pid, signal]);
      if (signal !== 0 && ends.includes(signal)) there = false;
      return true;
    };
    const signals = (): unknown[] => sent.filter(([, signal]) => signal !== 0);
    return { kill, signals };
  }

  it('asks once, and is done as soon as nobody is left', async () => {
    const { kill, signals } = group('SIGINT');
    await endGroup(7, { kill, graceMs: 60_000 });
    expect(signals()).toEqual([[-7, 'SIGINT']]);
  });

  it('kills what does not listen, whoever of the group that is', async () => {
    const { kill, signals } = group('SIGKILL');
    await endGroup(7, { kill, graceMs: 120 });
    expect(signals()).toEqual([
      [-7, 'SIGINT'],
      [-7, 'SIGKILL'],
    ]);
  });
});

describe('npm run dev', () => {
  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'])('ends both servers on %s', async (signal) => {
    const terminal = new EventEmitter();
    const list = [part('one', SERVER, 'child'), part('two', SERVER, 'child')];
    const done = runParts(list, print, terminal);
    await until(() => pids().length === 2);
    terminal.emit(signal);
    expect(await done).toBe(0);
    await until(() => !pids().some(alive));
  });

  it('gives the servers no more of the terminal than they need', async () => {
    vi.stubEnv('SOME_API_TOKEN', 'not-for-them');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'not-for-them');
    const text = "console.log('env ' + JSON.stringify(process.env));";
    await startAll([{ ...part('one', text), env: { OWN: '1' } }], print).done;
    const line = lines.find((each) => each.startsWith('[one] env ')) ?? '';
    const env = JSON.parse(line.slice('[one] env '.length)) as Record<string, string>;
    expect(line).not.toContain('not-for-them');
    expect(env['OWN']).toBe('1');
    const names = Object.keys(env).map((name) => name.toUpperCase());
    expect(names).toContain('PATH');
    expect(names).toContain(process.platform === 'win32' ? 'SYSTEMROOT' : 'HOME');
  });

  it('keeps the servers from asking the internet for news', () => {
    const [emulator, worker] = parts('/repo');
    expect(emulator?.env).toEqual({ CI: '1', NO_UPDATE_NOTIFIER: '1' });
    expect(worker?.env).toEqual({
      WRANGLER_HIDE_BANNER: 'true',
      WRANGLER_SEND_METRICS: 'false',
      CLOUDFLARE_CF_FETCH_ENABLED: 'false',
    });
  });

  it('serves the app at the address that the Worker expects, with the rest of its folder', () => {
    const [, , app, ...more] = parts('/repo');
    expect(more).toEqual([]);
    expect(app?.name).toBe('app');
    expect(app?.args).toHaveLength(1);
    expect(app?.args[0]?.replaceAll('\\', '/')).toMatch(/\/node_modules\/vite\/bin\/vite\.js$/);
    expect(app?.cwd).toBe(join('/repo', 'apps', 'web'));
    // Vite reads its port and its proxy from its own config.
    const config = readFileSync('apps/web/vite.config.ts', 'utf8');
    const { port, hostname } = new URL(readEnvironment('.', 'dev').marks.app_origin);
    expect(config).toContain(`host: '${hostname}'`);
    expect(config).toContain(`port: ${port}`);
    expect(config).toContain("'/api': 'http://localhost:8787'");
  });

  it('starts the sign-in emulator and the Worker, on this computer only', () => {
    const [emulator, worker] = parts('/repo');
    expect(emulator?.args.slice(1)).toEqual([
      'emulators:start',
      '--only=auth',
      '--project=demo-pitchkin',
    ]);
    expect(emulator?.cwd).toBe(join('/repo', 'tools', 'firebase-emulator'));
    expect(worker?.args.slice(1)).toEqual(
      expect.arrayContaining(['dev', '--env=dev', '--port=8787', '--local']),
    );
    expect(worker?.args.join(' ')).not.toMatch(/remote|tunnel/);
    // The Worker refuses any other host than the one of its settings.
    const { app_origin: origin } = readEnvironment('.', 'dev').marks;
    const upstream = worker?.args.find((arg) => arg.startsWith('--local-upstream='));
    expect(worker?.args).toContain('--upstream-protocol=http');
    expect(`http://${upstream?.split('=')[1]}`).toBe(origin);
  });

  it('says what to run first, one step after another', async () => {
    const lacks = (name: string): Promise<string | null> =>
      missing('/repo', (path) => !path.replaceAll('\\', '/').includes(name), []);
    expect(await lacks('firebase')).toContain(
      'npm ci --ignore-scripts --prefix tools/firebase-emulator',
    );
    expect(await lacks('.dev.vars')).toContain('npm run dev:keys');
    expect(await lacks('.wrangler/state')).toContain('npm run db:local');
    expect(await missing('/repo', () => true, [])).toBeNull();
  });

  it('needs the ports of all three', () => {
    expect(DEV_PORTS).toEqual([9099, 8787, 5173]);
  });

  it.each(['127.0.0.1', '::1'])('says which port is taken at %s', async (host) => {
    const server = createServer();
    await new Promise<void>((done) => server.listen({ port: 0, host, ipv6Only: true }, done));
    const { port } = server.address() as { port: number };
    expect(await missing('/repo', () => true, [port])).toContain(`Port ${port} is taken`);
    await new Promise((done) => server.close(done));
    expect(await missing('/repo', () => true, [port])).toBeNull();
  });
});
