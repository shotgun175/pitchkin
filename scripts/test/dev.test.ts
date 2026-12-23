import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readEnvironment } from '../db-seed-meta.mjs';
import { missing, parts, startAll } from '../dev.mjs';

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
afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

/** Writes a script and gives what starts it. */
function part(name: string, text: string, ...args: string[]) {
  const file = join(folder, `${name}.cjs`);
  writeFileSync(file, text);
  // Not in the folder itself: Windows deletes none that a process has just worked in.
  return { name, args: [file, ...args], cwd: tmpdir() };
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
    // Windows cannot say what a process started once it is gone.
    for (const pid of pids()) if (alive(pid)) process.kill(pid);
    await until(() => !pids().some(alive));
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

describe('npm run dev', () => {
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

  it('says which port is taken', async () => {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    expect(await missing('/repo', () => true, [port])).toContain(`Port ${port} is taken`);
    await new Promise((done) => server.close(done));
    expect(await missing('/repo', () => true, [port])).toBeNull();
  });
});
