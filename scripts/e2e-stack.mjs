// The servers of the end-to-end tests: the built app and the Worker at one address, with databases of their
// own, and the sign-in emulator. Playwright starts this and stops it (webServer in e2e/playwright.config.ts).
// It runs by itself too, to look at the app that the tests see:
//
//   npm run build:e2e
//   node scripts/e2e-stack.mjs
//
// The databases are new at each start, in .wrangler/e2e-state. The Worker answers only once the databases
// and the emulator are ready, so whoever waits for /api/health waits for all of them.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  appPort,
  BLOCK_SIZE,
  BLOCKS,
  EMULATOR,
  inviteOf,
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
import { keptFolder } from './lib/keeper.mjs';
import { d1Execute, runSql } from './lib/wrangler.mjs';

/** @typedef {import('./dev.mjs').Part} Part */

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
 * Makes the databases anew, with everything the tests find in them.
 *
 * @param {number} port The port of the app.
 * @param {(line: string) => void} print Writes a line.
 * @returns {Promise<void>}
 * @throws {Error} When that fails.
 */
async function prepareState(port, print) {
  rmSync(STATE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const code = await dbLocal(['--env', 'e2e', '--persist-to', STATE], { print });
  if (code !== 0) throw new Error('The databases could not be made.');
  await runSql(`${seedStatements(port).join('\n')}\n`, (file) =>
    d1Execute('e2e', DATABASE, file, { persistTo: STATE }),
  );
  mkdirSync(TAKEN);
  print(`${BLOCKS * BLOCK_SIZE} invites are ready.`);
}

/**
 * Runs the servers until a signal comes or one of them ends. Nothing that it started is left afterwards,
 * and neither are the keys, also when it is killed.
 *
 * @param {object} stack What to run.
 * @param {{ app: number, emulator: number }} stack.ports The ports, which must be free.
 * @param {Part} stack.emulator The sign-in emulator.
 * @param {(keys: string) => Part} stack.worker The Worker, given the file with its keys.
 * @param {() => Promise<void>} stack.prepare Makes the databases.
 * @param {(line: string) => void} stack.print Writes a line.
 * @param {import('node:events').EventEmitter} [stack.terminal] Where the signals come in.
 * @returns {Promise<number>} The exit code: 0 when it was stopped, 1 when something failed.
 */
export async function runStack({ ports, emulator, worker, prepare, print, terminal = process }) {
  const taken = await takenPort([ports.app, ports.emulator]);
  if (taken !== null) {
    print(taken);
    return 1;
  }
  const kept = keptFolder();
  /** @type {ReturnType<typeof startAll>[]} */
  const running = [];
  let stopping = false;
  const stop = () => {
    stopping = true;
    for (const each of running) each.stop();
  };
  /** @param {Part} part */
  const start = (part) => {
    const server = startAll([part], print);
    running.push(server);
    kept.add(server.pids);
    void server.done.then(stop);
  };
  const answers = async () => {
    while (!stopping && !(await isTaken(ports.emulator)))
      await new Promise((done) => setTimeout(done, LOOK_MS));
  };
  for (const signal of SIGNALS) terminal.on(signal, stop);
  let failed = false;
  try {
    if (writeKeys([], { folder: kept.folder, print }) !== 0) throw new Error('There are no keys.');
    start(emulator);
    await Promise.all([prepare(), answers()]);
    if (!stopping) start(worker(join(kept.folder, '.dev.vars')));
  } catch (error) {
    failed = true;
    print(error instanceof Error ? error.message : 'It failed.');
    stop();
  }
  const codes = await Promise.all(running.map(({ done }) => done));
  for (const signal of SIGNALS) terminal.off(signal, stop);
  kept.remove();
  return failed || codes.some((code) => code !== 0) ? 1 : 0;
}

/**
 * Runs the command.
 *
 * @returns {Promise<number>} The exit code.
 */
async function main() {
  const print = (/** @type {string} */ line) => console.log(line);
  const lacks =
    lacksEmulator(ROOT) ??
    (existsSync(join(ROOT, 'apps', 'web', 'build-e2e', 'index.html'))
      ? null
      : 'The app is not built. Run: npm run build:e2e');
  if (lacks !== null) {
    console.error(lacks);
    return 1;
  }
  const app = appPort();
  const host = `localhost:${app}`;
  print(`The app and the API will answer at http://${host}, the sign-in emulator at ${EMULATOR}.`);
  return runStack({
    ports: { app, emulator: EMULATOR_PORT },
    emulator: emulatorPart(ROOT),
    worker: (keys) =>
      workerPart(ROOT, {
        env: 'e2e',
        port: app,
        host,
        more: [`--persist-to=${STATE}`, `--env-file=${keys}`, `--var=APP_ORIGIN:http://${host}`],
      }),
    prepare: () => prepareState(app, print),
    print,
  });
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'It failed.');
    process.exitCode = 1;
  }
}
