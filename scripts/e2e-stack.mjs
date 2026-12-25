// The servers of the end-to-end tests: the built app and the Worker at one address, with databases of their
// own, and the sign-in emulator. Playwright starts this and stops it (webServer in e2e/playwright.config.ts).
// It runs by itself too, to look at the app that the tests see:
//
//   npm run build:e2e
//   node scripts/e2e-stack.mjs
//
// Another built app and the other local environment can be named: --assets <folder> --env <dev|e2e>.
//
// The databases are new at each start, in .wrangler/e2e-state. The Worker answers only once the databases
// and the emulator are ready, so whoever waits for /api/health waits for all of them. What the servers say
// is also in e2e/test-results/stack.log.
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  appPort,
  BLOCK_SIZE,
  BLOCKS,
  EMULATOR,
  inviteOf,
  LOCK,
  LOG,
  OWNER_INVITE,
  ROOT,
  STATE,
  TAKEN,
} from '../e2e/stack.ts';
import { main as dbLocal } from './db-local.mjs';
import {
  EMULATOR_PORT,
  emulatorPart,
  isTaken,
  lacksEmulator,
  startAll,
  takenPort,
  workerPart,
} from './dev.mjs';
import { main as writeKeys } from './gen-dev-vars.mjs';
import { isMain } from './lib/cli.mjs';
import { takeFolder } from './lib/folder-lock.mjs';
import { isAlive, keptFolder, LOOK_MS as PARENT_LOOK_MS } from './lib/keeper.mjs';
import { d1Execute, runSql } from './lib/wrangler.mjs';

/** @typedef {import('./dev.mjs').Part} Part */
/**
 * What the stack serves: the folder of a built app, and the environment of the Worker and its databases.
 *
 * @typedef {{ folder: string, env: 'dev' | 'e2e' }} Served
 */

const USAGE = 'Usage: node scripts/e2e-stack.mjs [--assets <folder>] [--env <dev|e2e>]';
/** What the app is made of. Whatever is newer than the built app is not in it. */
const SOURCES = [
  ...['apps/web/src', 'apps/web/static', 'apps/web/config', 'apps/web/vite.config.ts'],
  'packages/engine/src',
];

const DATABASE = 'pitchkin-ledger';
/** The account that made the invites. */
const INVITER = '00000000-0000-7000-8000-000000000001';
/** How long the invites are good, in seconds: longer than any run. */
const GOOD_FOR = 86_400;
/** How many invites one statement stores: D1 takes at most 100,000 bytes. */
const ROWS = 400;
/** What a value must look like before it is written into SQL. */
const PATTERNS = {
  id: /^[A-Za-z0-9_-]{22}$/,
  hash: /^[0-9a-f]{64}$/,
  owner_hash: /^[A-Za-z0-9_-]{43}$/,
  app_origin: /^http:\/\/localhost:\d{1,5}$/,
};
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
/** How long to wait between two looks at the emulator, in milliseconds. */
const LOOK_MS = 100;

/**
 * Reads the command line.
 *
 * @param {string[]} argv The arguments.
 * @returns {Served | null} What to serve, or null when they cannot be read.
 */
export function readArgs(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        assets: { type: 'string', default: 'apps/web/build-e2e' },
        env: { type: 'string', default: 'e2e' },
      },
    });
    const { assets, env } = values;
    if (assets === '' || (env !== 'dev' && env !== 'e2e')) return null;
    return { folder: resolve(ROOT, assets), env };
  } catch {
    return null;
  }
}

/**
 * Reads the process that the stack must not outlive.
 *
 * @param {string} [given] Its number. Playwright's settings hand it over in E2E_PARENT.
 * @returns {number | null} The process, or null when there is none, as by hand.
 */
export const parentOf = (given = process.env['E2E_PARENT'] ?? '') =>
  /^[1-9]\d*$/.test(given) ? Number(given) : null;

/**
 * Finds the last change in a folder. One that lost a file changed too, which only the folder itself says.
 *
 * @param {string} path The file or folder.
 * @returns {number} The time.
 */
function lastChange(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(stat.mtimeMs, ...readdirSync(path).map((name) => lastChange(join(path, name))));
}

/**
 * Says whether the app still has to be built, for the first time or again.
 *
 * @param {string} root The repository root.
 * @param {string} folder The folder of the built app.
 * @returns {string | null} What to do, or null when it can be served.
 */
export function lacksApp(root, folder) {
  const command =
    new Map([
      [join(root, 'apps', 'web', 'build-e2e'), 'Run: npm run build:e2e'],
      [join(root, 'apps', 'web', 'build'), 'Run: npm run build'],
    ]).get(folder) ?? `Build it into ${folder}`;
  const index = join(folder, 'index.html');
  if (!existsSync(index)) return `The app is not built. ${command}`;
  const built = lastChange(index);
  return SOURCES.some((source) => lastChange(join(root, source)) > built)
    ? `The built app is older than its code. ${command}`
    : null;
}

/**
 * Checks a value and quotes it.
 *
 * @param {keyof typeof PATTERNS} what What it is.
 * @param {string} value The value.
 * @returns {string} The value for SQL.
 */
function quoted(what, value) {
  if (!PATTERNS[what].test(value)) throw new Error(`not a good ${what}`);
  return `'${value}'`;
}

/**
 * Writes the SQL for what the tests find in the ledger: the invites, the invite of the owner, and the
 * address of the app when it is another one than in wrangler.jsonc.
 *
 * @param {number} port The port of the app.
 * @returns {string[]} The statements.
 */
export function seedStatements(port) {
  /** @param {string} secret */
  const hash = (secret) => createHash('sha256').update(secret);
  const rows = Array.from({ length: BLOCKS * BLOCK_SIZE }, (_, index) => {
    const { id, secret } = inviteOf(index);
    return `(${quoted('id', id)}, X${quoted('hash', hash(secret).digest('hex'))}, '${INVITER}', 1000 * unixepoch(), 1000 * (unixepoch() + ${GOOD_FOR}))`;
  });
  const invites = [];
  for (let from = 0; from < rows.length; from += ROWS)
    invites.push(
      `INSERT INTO invites (id, secret_hash, created_by, created_at, expires_at) VALUES\n${rows.slice(from, from + ROWS).join(',\n')};`,
    );
  const owner = quoted('owner_hash', hash(OWNER_INVITE.secret).digest('base64url'));
  return [
    `INSERT INTO accounts (id, display_name, created_at, updated_at) VALUES ('${INVITER}', 'Inviter', 1000 * unixepoch(), 1000 * unixepoch());`,
    ...invites,
    `INSERT INTO meta (key, value) VALUES ('owner_invite_hash', ${owner});`,
    `INSERT INTO meta (key, value) VALUES ('owner_invite_until', CAST(1000 * (unixepoch() + ${GOOD_FOR}) AS TEXT));`,
    `UPDATE meta SET value = ${quoted('app_origin', `http://localhost:${port}`)} WHERE key = 'app_origin';`,
  ];
}

/**
 * Says how the Worker is started with a built app.
 *
 * @param {Served & { port: number }} what The app, the environment and the port.
 * @returns {(keys: string) => Part} The server, given the file with its keys.
 */
export function workerOf({ folder, env, port }) {
  const host = `localhost:${port}`;
  return (keys) =>
    workerPart(ROOT, {
      env,
      port,
      host,
      more: [
        `--assets=${folder}`,
        `--persist-to=${STATE}`,
        `--env-file=${keys}`,
        `--var=APP_ORIGIN:http://${host}`,
      ],
    });
}

/**
 * Makes the databases anew, with everything the tests find in them.
 *
 * @param {{ port: number, env: Served['env'], signal: AbortSignal }} what The port of the app, the
 *   environment, and what says that nobody wants the databases any more.
 * @param {(line: string) => void} print Writes a line.
 * @returns {Promise<void>}
 * @throws {Error} When that fails, with the reason.
 */
async function prepareState({ port, env, signal }, print) {
  rmSync(STATE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  /** @type {string[]} */
  const said = [];
  const code = await dbLocal(['--env', env, '--persist-to', STATE], {
    print: (line) => said.push(line),
    signal,
  });
  if (code !== 0) throw new Error(['The databases could not be made.', ...said].join('\n'));
  for (const line of said) print(line);
  signal.throwIfAborted();
  await runSql(`${seedStatements(port).join('\n')}\n`, (file) =>
    d1Execute(env === 'dev' ? 'local' : env, DATABASE, file, { persistTo: STATE }),
  );
  mkdirSync(TAKEN);
  print(`${BLOCKS * BLOCK_SIZE} invites are ready.`);
}

/**
 * Keeps lines in a file, without the values of the keys. A file that cannot be written, for example because
 * somebody clears the folder at that moment, is no reason to stop.
 *
 * @param {string} file The file. What it held is gone.
 * @returns {{ hide: (keys: string) => void, clean: (line: string) => string, add: (line: string) => void }}
 *   What reads the values to hide from a file of keys, what takes them out of a line, and what adds a line.
 */
function logOf(file) {
  /** @type {string[]} */
  let values = [];
  const attempt = (/** @type {() => void} */ act) => {
    try {
      act();
    } catch {
      // The line is on the terminal all the same.
    }
  };
  attempt(() => rmSync(file, { force: true }));
  return {
    hide: (keys) => {
      const found = readFileSync(keys, 'utf8').matchAll(/^\w+=(['"]?)(.+)\1$/gm);
      values = Array.from(found, ([, , value = '']) => value);
    },
    clean: (line) => values.reduce((text, value) => text.replaceAll(value, '(hidden)'), line),
    add: (line) =>
      attempt(() => {
        mkdirSync(dirname(file), { recursive: true });
        appendFileSync(file, `${line}\n`);
      }),
  };
}

/**
 * Runs the servers until a signal comes or one of them ends. Nothing that it started is left afterwards,
 * and neither are the keys, also when it is killed.
 *
 * @param {object} stack What to run.
 * @param {{ app: number, emulator: number }} stack.ports The ports, which must be free.
 * @param {Part} stack.emulator The sign-in emulator.
 * @param {(keys: string) => Part} stack.worker The Worker, given the file with its keys.
 * @param {(signal: AbortSignal, print: (line: string) => void) => Promise<void>} stack.prepare Makes the
 *   databases, or stops at the next good place once the signal says so.
 * @param {string} stack.lock The folder that says who works with the databases.
 * @param {string} stack.log The file for all lines.
 * @param {number | null} [stack.parent] The process that wanted this. It ends when that one is gone.
 * @param {(line: string) => void} stack.print Writes a line of the servers.
 * @param {(line: string) => void} stack.complain Writes why it does not start, or stops.
 * @param {import('node:events').EventEmitter} [stack.terminal] Where the signals come in.
 * @returns {Promise<number>} The exit code: 0 when it was stopped, 1 when something failed.
 */
export async function runStack({ lock, complain, ...stack }) {
  // First of all, since a server takes its port only seconds later.
  const mine = await takeFolder(lock);
  if ('holder' in mine) {
    complain(
      `Another run of the stack is at work (process ${mine.holder}). Wait for it, or stop it. If that process is something else, delete ${lock}`,
    );
    return 1;
  }
  try {
    return await runAlone({ complain, ...stack });
  } finally {
    await mine.release();
  }
}

/**
 * Runs the servers once nobody else can.
 *
 * @param {Omit<Parameters<typeof runStack>[0], 'lock'>} stack What to run.
 * @returns {Promise<number>} The exit code.
 */
async function runAlone({
  ports,
  emulator,
  worker,
  prepare,
  log,
  parent = null,
  terminal = process,
  ...lines
}) {
  const kept = logOf(log);
  /** @param {(line: string) => void} write @returns {(line: string) => void} */
  const both = (write) => (line) => {
    const clean = kept.clean(line);
    write(clean);
    kept.add(clean);
  };
  const [print, complain] = [both(lines.print), both(lines.complain)];
  const taken = await takenPort([ports.app, ports.emulator]);
  if (taken !== null) {
    complain(taken);
    return 1;
  }
  const keys = keptFolder();
  /** @type {ReturnType<typeof startAll>[]} */
  const running = [];
  const stopping = new AbortController();
  const stop = () => {
    stopping.abort();
    for (const each of running) each.stop();
  };
  /** @param {Part} part */
  const start = (part) => {
    const server = startAll([part], print, undefined, complain);
    running.push(server);
    keys.add(server.pids);
    void server.done.then(stop);
  };
  const answers = async () => {
    while (!stopping.signal.aborted && !(await isTaken(ports.emulator)))
      await new Promise((done) => setTimeout(done, LOOK_MS));
  };
  for (const signal of SIGNALS) terminal.on(signal, stop);
  const looking = setInterval(() => {
    if (parent === null || stopping.signal.aborted || isAlive(parent)) return;
    complain('The process that started this is gone, so everything stops.');
    stop();
  }, PARENT_LOOK_MS);
  let failed = false;
  try {
    if (writeKeys([], { folder: keys.folder, print }) !== 0) throw new Error('There are no keys.');
    const file = join(keys.folder, '.dev.vars');
    kept.hide(file);
    start(emulator);
    await Promise.all([prepare(stopping.signal, print), answers()]);
    if (!stopping.signal.aborted) start(worker(file));
  } catch (error) {
    // Whoever stopped it knows why the databases are not there.
    if (!stopping.signal.aborted) {
      failed = true;
      complain(error instanceof Error ? error.message : 'It failed.');
    }
    stop();
  }
  const codes = await Promise.all(running.map(({ done }) => done));
  clearInterval(looking);
  for (const signal of SIGNALS) terminal.off(signal, stop);
  keys.remove();
  return failed || codes.some((code) => code !== 0) ? 1 : 0;
}

/**
 * Runs the command.
 *
 * @param {string[]} argv The arguments.
 * @returns {Promise<number>} The exit code.
 */
async function main(argv) {
  const print = (/** @type {string} */ line) => console.log(line);
  // Playwright shows this output and not the other.
  const complain = (/** @type {string} */ line) => console.error(line);
  const served = readArgs(argv);
  if (served === null) {
    complain(USAGE);
    return 1;
  }
  const lacks = lacksEmulator(ROOT) ?? lacksApp(ROOT, served.folder);
  if (lacks !== null) {
    complain(lacks);
    return 1;
  }
  const port = appPort();
  print(
    `The app and the API will answer at http://localhost:${port}, the sign-in emulator at ${EMULATOR}.`,
  );
  return runStack({
    ports: { app: port, emulator: EMULATOR_PORT },
    emulator: emulatorPart(ROOT),
    worker: workerOf({ ...served, port }),
    prepare: (signal, say) => prepareState({ port, env: served.env, signal }, say),
    lock: LOCK,
    log: LOG,
    parent: parentOf(),
    print,
    complain,
  });
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'It failed.');
    process.exitCode = 1;
  }
}
