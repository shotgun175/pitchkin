// npm run dev: runs the sign-in emulator and the Worker on this computer, side by side, until Ctrl+C or
// until one of them ends. Whatever one of them started ends with it.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isMain } from './lib/cli.mjs';
import { repoRoot } from './lib/git.mjs';
import { wranglerEntry } from './lib/wrangler.mjs';

/** @typedef {{ name: string, args: string[], cwd: string }} Part One server: a Node script and its arguments. */

const EMULATOR_PORT = 9099;
const WORKER_PORT = 8787;
/** The host of APP_ORIGIN in the dev environment of wrangler.jsonc. */
const APP_HOST = 'localhost:5173';
const EMULATOR = ['tools', 'firebase-emulator'];
const FIREBASE = [...EMULATOR, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'];
/** How long a server may take to end by itself, in milliseconds. */
const GRACE_MS = 5_000;
/** How long the last lines of a server that ended may take, in milliseconds. */
const LAST_LINES_MS = 1_000;

/**
 * Lists the servers.
 *
 * @param {string} root The repository root.
 * @returns {Part[]} How each is started.
 */
export function parts(root) {
  return [
    {
      name: 'emulator',
      args: [join(root, ...FIREBASE), 'emulators:start', '--only=auth', '--project=demo-pitchkin'],
      cwd: join(root, ...EMULATOR),
    },
    {
      name: 'worker',
      args: [
        wranglerEntry(),
        'dev',
        '--env=dev',
        `--port=${WORKER_PORT}`,
        '--local',
        // The Worker answers for the app's own address only. So a request that comes straight to its port
        // gets that address, as one that comes through the app has it anyway.
        `--local-upstream=${APP_HOST}`,
        '--upstream-protocol=http',
      ],
      cwd: root,
    },
  ];
}

/**
 * Says whether something on this computer answers at a port.
 *
 * @param {number} port The port.
 * @returns {Promise<boolean>} True when it is taken.
 */
function isTaken(port) {
  const asks = ['127.0.0.1', '::1'].map(
    (host) =>
      new Promise((done) => {
        const socket = connect({ host, port });
        socket.once('connect', () => (socket.destroy(), done(true)));
        socket.once('error', () => done(false));
      }),
  );
  return Promise.all(asks).then((taken) => taken.includes(true));
}

/**
 * Says what must be done before the servers can run.
 *
 * @param {string} root The repository root.
 * @param {(path: string) => boolean} [exists] Says whether a file or folder is there.
 * @param {number[]} [ports] The ports that must be free.
 * @returns {Promise<string | null>} What to do, or null when they can start.
 */
export async function missing(root, exists = existsSync, ports = [EMULATOR_PORT, WORKER_PORT]) {
  if (!exists(join(root, ...FIREBASE)))
    return 'The sign-in emulator is not installed. Run: npm ci --ignore-scripts --prefix tools/firebase-emulator';
  if (!exists(join(root, '.dev.vars'))) return 'There are no local keys yet. Run: npm run dev:keys';
  if (!exists(join(root, '.wrangler', 'state')))
    return 'There is no local database yet. Run: npm run db:local';
  for (const port of ports)
    if (await isTaken(port))
      return `Port ${port} is taken. Stop the program that uses it, perhaps another npm run dev, and try again.`;
  return null;
}

/**
 * Ends a server and everything it started.
 *
 * @param {import('node:child_process').ChildProcess} child The server.
 * @returns {void}
 */
function end(child) {
  const { pid } = child;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    // The number of a process that ended may be that of another one by now.
    if (child.exitCode !== null || child.signalCode !== null) return;
    // Windows has no signal that a program could answer, and no group of processes.
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  /** @param {NodeJS.Signals} signal */
  const send = (signal) => {
    try {
      process.kill(-pid, signal);
    } catch {
      // The whole group is gone.
    }
  };
  send('SIGINT');
  setTimeout(() => send('SIGKILL'), GRACE_MS).unref();
}

/**
 * Starts servers and joins their output. When one ends, all end.
 *
 * @param {Part[]} list The servers.
 * @param {(line: string) => void} print Writes a line.
 * @returns {{ stop: () => void, done: Promise<number> }} What ends them all, and the exit code once none
 *   is left: 0 when they were stopped, 1 when one ended by itself.
 */
export function startAll(list, print) {
  let stopping = false;
  let code = 0;
  const children = list.map(({ name, args, cwd }) => {
    const child = spawn(process.execPath, args, {
      cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // A group of its own, so that what it started can be ended with it.
      detached: process.platform !== 'win32',
      env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' },
    });
    for (const stream of [child.stdout, child.stderr])
      createInterface({ input: stream }).on('line', (line) => print(`[${name}] ${line}`));
    return { name, child };
  });
  const stop = () => {
    stopping = true;
    for (const { child } of children) end(child);
  };
  const ends = children.map(
    ({ name, child }) =>
      new Promise((done) => {
        /** @param {string} how */
        const ended = (how) => {
          if (!stopping) {
            code = 1;
            print(`${name} stopped (${how}), so everything stops.`);
            stop();
          }
          done(undefined);
        };
        child.once('error', () => ended('it did not start'));
        // Its last lines may still be on their way. But something it started can keep the output open.
        child.once('exit', (exit) => {
          const last = setTimeout(() => {
            child.stdout.destroy();
            child.stderr.destroy();
          }, LAST_LINES_MS);
          child.once('close', () => {
            clearTimeout(last);
            ended(`exit code ${exit}`);
          });
        });
      }),
  );
  return { stop, done: Promise.all(ends).then(() => code) };
}

/**
 * Runs the command.
 *
 * @returns {Promise<number>} The exit code.
 */
async function main() {
  const root = repoRoot();
  const first = await missing(root);
  if (first !== null) {
    console.error(first);
    return 1;
  }
  const all = startAll(parts(root), (line) => console.log(line));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, all.stop);
  console.log(`The Worker will answer at http://localhost:${WORKER_PORT}/api/health.`);
  console.log(`The sign-in emulator will answer at http://127.0.0.1:${EMULATOR_PORT}.`);
  console.log('Ctrl+C stops both.');
  return all.done;
}

if (isMain(import.meta.url)) process.exitCode = await main();
