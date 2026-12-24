// npm run dev: runs the sign-in emulator, the Worker and the app on this computer, side by side, until
// Ctrl+C or until one of them ends. Whatever one of them started ends with it; only on Windows what a
// server that ended by itself had started may stay.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { isMain } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';
import { wranglerEntry } from './lib/wrangler.mjs';

/**
 * One server: a Node script, its arguments, its folder and the variables it gets beyond the usual ones.
 *
 * @typedef {{ name: string, args: string[], cwd: string, env: Record<string, string> }} Part
 */

/** Where the emulator answers. Its firebase.json, the Worker and the app all name this port. */
export const EMULATOR_PORT = 9099;
const WORKER_PORT = 8787;
/** The host of APP_ORIGIN in the dev environment of wrangler.jsonc. */
const APP_HOST = 'localhost:5173';
/**
 * The ports of the three. The emulator also uses 4400 and 4500, but takes the next free one when they are
 * not, so they are no reason to stop.
 */
export const DEV_PORTS = [EMULATOR_PORT, WORKER_PORT, 5173];
const EMULATOR = ['tools', 'firebase-emulator'];
const FIREBASE = [...EMULATOR, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'];
/** How long a server may take to end by itself, in milliseconds. */
const GRACE_MS = 5_000;
/** How long to wait between two looks at whether a group of processes is gone, in milliseconds. */
const LOOK_MS = 50;
/**
 * The variables of the terminal that a server gets: what a program needs to run at all. Whatever else the
 * terminal holds, tokens among it, is no business of the hundreds of packages behind the servers.
 */
const PASSED_ON = new Set([
  ...['PATH', 'PATHEXT', 'HOME', 'TMPDIR', 'TEMP', 'TMP'],
  ...['SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PROGRAMDATA'],
  ...['USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA'],
]);
/** How long the last lines of a server that ended may take, in milliseconds. */
const LAST_LINES_MS = 1_000;

/**
 * Says how the sign-in emulator is started.
 *
 * @param {string} root The repository root.
 * @returns {Part} The server.
 */
export function emulatorPart(root) {
  return {
    name: 'emulator',
    args: [join(root, ...FIREBASE), 'emulators:start', '--only=auth', '--project=demo-pitchkin'],
    cwd: join(root, ...EMULATOR),
    // Without these it asks for messages and updates, and a message may tell it to stop.
    env: { CI: '1', NO_UPDATE_NOTIFIER: '1' },
  };
}

/**
 * Says how the Worker is started, on this computer only.
 *
 * @param {string} root The repository root.
 * @param {{ env: 'dev' | 'e2e', port: number, host: string, more?: string[] }} how The environment, the
 *   port, the host and port of the app's address, and more arguments.
 * @returns {Part} The server.
 */
export function workerPart(root, { env, port, host, more = [] }) {
  return {
    name: 'worker',
    args: [
      wranglerEntry(),
      'dev',
      `--env=${env}`,
      `--port=${port}`,
      '--local',
      // The Worker answers for the app's own address only. So a request that comes straight to its port
      // gets that address, as one that comes through the app has it anyway.
      `--local-upstream=${host}`,
      '--upstream-protocol=http',
      ...more,
    ],
    cwd: root,
    env: {
      WRANGLER_HIDE_BANNER: 'true',
      WRANGLER_SEND_METRICS: 'false',
      // It would ask Cloudflare where this computer is.
      CLOUDFLARE_CF_FETCH_ENABLED: 'false',
    },
  };
}

/**
 * Lists the servers.
 *
 * @param {string} root The repository root.
 * @returns {Part[]} How each is started.
 */
export function parts(root) {
  const vite = createRequire(import.meta.url).resolve('vite/package.json');
  return [
    emulatorPart(root),
    workerPart(root, { env: 'dev', port: WORKER_PORT, host: APP_HOST }),
    {
      name: 'app',
      args: [join(dirname(vite), 'bin', 'vite.js')],
      cwd: join(root, 'apps', 'web'),
      env: {},
    },
  ];
}

/**
 * Says whether something on this computer answers at a port.
 *
 * @param {number} port The port.
 * @returns {Promise<boolean>} True when it is taken.
 */
export function isTaken(port) {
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
 * Finds the first of some ports that is taken.
 *
 * @param {number[]} ports The ports.
 * @returns {Promise<string | null>} What to do about it, or null when all are free.
 */
export async function takenPort(ports) {
  for (const port of ports)
    if (await isTaken(port))
      return `Port ${port} is taken. Stop the program that uses it, perhaps another npm run dev, and try again.`;
  return null;
}

/**
 * Says whether the sign-in emulator still has to be installed.
 *
 * @param {string} root The repository root.
 * @param {(path: string) => boolean} [exists] Says whether a file or folder is there.
 * @returns {string | null} What to do, or null when it is there.
 */
export function lacksEmulator(root, exists = existsSync) {
  return exists(join(root, ...FIREBASE))
    ? null
    : 'The sign-in emulator is not installed. Run: npm ci --ignore-scripts --prefix tools/firebase-emulator';
}

/**
 * Says what must be done before the servers can run.
 *
 * @param {string} root The repository root.
 * @param {(path: string) => boolean} [exists] Says whether a file or folder is there.
 * @param {number[]} [ports] The ports that must be free.
 * @returns {Promise<string | null>} What to do, or null when they can start.
 */
export async function missing(root, exists = existsSync, ports = DEV_PORTS) {
  const emulator = lacksEmulator(root, exists);
  if (emulator !== null) return emulator;
  if (!exists(join(root, '.dev.vars'))) return 'There are no local keys yet. Run: npm run dev:keys';
  if (!exists(join(root, '.wrangler', 'state')))
    return 'There is no local database yet. Run: npm run db:local';
  return takenPort(ports);
}

/**
 * Ends a group of processes: it asks them, and kills whoever is left after a while. The first process of
 * the group may be gone long before the rest.
 *
 * @param {number} pid The process the group is named after.
 * @param {{ kill?: (pid: number, signal: NodeJS.Signals | 0) => boolean, graceMs?: number }} [parts] What
 *   sends a signal and how long they may take, for a test.
 * @returns {Promise<void>} When none is left, or all were killed.
 */
export async function endGroup(pid, { kill = process.kill, graceMs = GRACE_MS } = {}) {
  /** @param {NodeJS.Signals | 0} signal */
  const reaches = (signal) => {
    try {
      return kill(-pid, signal);
    } catch {
      return false;
    }
  };
  if (!reaches('SIGINT')) return;
  for (let waited = 0; waited < graceMs; waited += LOOK_MS) {
    if (!reaches(0)) return;
    await new Promise((done) => setTimeout(done, LOOK_MS));
  }
  reaches('SIGKILL');
}

/**
 * Ends a server and everything it started.
 *
 * @param {import('node:child_process').ChildProcess} child The server.
 * @param {{ platform?: NodeJS.Platform, group?: (pid: number) => Promise<void> }} [parts] The system, and
 *   what ends a group, for a test.
 * @returns {Promise<void>} When that is done.
 */
export async function end(child, { platform = process.platform, group = endGroup } = {}) {
  const { pid } = child;
  if (pid === undefined) return;
  // The server may be gone and what it started not, so this comes before any look at the server.
  if (platform !== 'win32') return group(pid);
  // The number of a process that ended may be that of another one by now.
  if (child.exitCode !== null || child.signalCode !== null) return;
  // Windows has no signal that a program could answer, and no group of processes.
  spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
}

/**
 * Starts servers and joins their output. When one ends, all end.
 *
 * @param {Part[]} list The servers.
 * @param {(line: string) => void} print Writes a line.
 * @param {(child: import('node:child_process').ChildProcess) => Promise<void>} [endOne] What ends one of
 *   them, for a test.
 * @param {(line: string) => void} [complain] Writes the line that says which one ended by itself.
 * @returns {{ stop: () => void, done: Promise<number>, pids: number[] }} What ends them all, the exit code
 *   once none is left (0 when they were stopped, 1 when one ended by itself), and their process ids.
 */
export function startAll(list, print, endOne = end, complain = print) {
  let stopping = false;
  let code = 0;
  /** @type {Promise<void>[]} */
  let endings = [];
  const terminal = Object.entries(process.env).filter(([key]) => PASSED_ON.has(key.toUpperCase()));
  const children = list.map(({ name, args, cwd, env }) => {
    const child = spawn(process.execPath, args, {
      cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // A group of its own, so that what it started can be ended with it.
      detached: process.platform !== 'win32',
      env: { ...Object.fromEntries(terminal), ...env },
    });
    for (const stream of [child.stdout, child.stderr])
      createInterface({ input: stream }).on('line', (line) => print(`[${name}] ${line}`));
    return { name, child };
  });
  const stop = () => {
    if (stopping) return;
    stopping = true;
    endings = children.map(({ child }) => endOne(child));
  };
  const ends = children.map(
    ({ name, child }) =>
      new Promise((done) => {
        /** @param {string} how */
        const ended = (how) => {
          if (!stopping) {
            code = 1;
            complain(`${name} stopped (${how}), so everything stops.`);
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
  const done = Promise.all(ends)
    .then(() => Promise.all(endings))
    .then(() => code);
  return { stop, done, pids: children.flatMap(({ child }) => child.pid ?? []) };
}

/**
 * Runs servers until the terminal asks for the end, or one ends by itself.
 *
 * @param {Part[]} list The servers.
 * @param {(line: string) => void} print Writes a line.
 * @param {import('node:events').EventEmitter} [terminal] Where the signals of the terminal come in.
 * @returns {Promise<number>} The exit code.
 */
export function runParts(list, print, terminal = process) {
  const all = startAll(list, print);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) terminal.on(signal, all.stop);
  return all.done;
}

/**
 * Runs the command.
 *
 * @returns {Promise<number>} The exit code.
 */
async function main() {
  const root = ownRoot();
  const first = await missing(root);
  if (first !== null) {
    console.error(first);
    return 1;
  }
  console.log(`Open the app at http://${APP_HOST} once all three run.`);
  console.log(`The Worker will answer at http://localhost:${WORKER_PORT}/api/health.`);
  console.log(`The sign-in emulator will answer at http://127.0.0.1:${EMULATOR_PORT}.`);
  console.log('Ctrl+C stops all three.');
  return runParts(parts(root), (line) => console.log(line));
}

if (isMain(import.meta.url)) process.exitCode = await main();
