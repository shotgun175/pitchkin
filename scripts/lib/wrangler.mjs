// Runs SQL and migrations on a D1 database through the wrangler of this repository.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ownRoot } from './git.mjs';

/** @typedef {'local' | 'e2e' | 'staging' | 'production'} D1Target */
/** @typedef {{ persistTo?: string, entry?: string }} D1Options */
/** @typedef {(target: D1Target, database: string, sqlFile: string, options?: D1Options) => Promise<unknown>} Execute */

/**
 * Where each target is. Production is the top level of wrangler.jsonc, which an empty name says.
 *
 * @type {Record<D1Target, { env: string, remote: boolean }>}
 */
const TARGETS = {
  local: { env: 'dev', remote: false },
  e2e: { env: 'e2e', remote: false },
  staging: { env: 'staging', remote: true },
  production: { env: '', remote: true },
};
/** The longest SQL that fits a command line on Windows with room to spare, in characters. */
const MAX_COMMAND = 20_000;

/**
 * Finds wrangler's own entry file.
 *
 * @returns {string} Its path.
 */
export function wranglerEntry() {
  const manifest = createRequire(import.meta.url).resolve('wrangler/package.json');
  return join(dirname(manifest), 'bin', 'wrangler.js');
}

/**
 * Runs a Node script without a shell, so no argument is ever read as a command.
 *
 * @param {string[]} args The script and its arguments.
 * @returns {Promise<{ code: number | null, out: string, errors: string }>} How it ended, what it printed,
 *   and its errors. Those can quote the SQL, so they are shown only where nothing in it is private.
 */
function runNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: ownRoot(),
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' },
    });
    let [out, errors] = ['', ''];
    child.stdout.setEncoding('utf8').on('data', (/** @type {string} */ text) => (out += text));
    child.stderr.setEncoding('utf8').on('data', (/** @type {string} */ text) => (errors += text));
    child.once('error', () => reject(new Error('wrangler did not start')));
    child.once('close', (code) => resolve({ code, out, errors }));
  });
}

/**
 * Runs a file of SQL on a database and gives the results of its statements. D1 binds nothing here, so
 * a caller checks a value against a fixed pattern before it writes it into the file.
 *
 * On this computer wrangler gets the file. On Cloudflare it gets the text of the file as a command,
 * because the rows that a file reads there do not come back.
 *
 * @param {D1Target} target Which copy of the database.
 * @param {string} database Its name in wrangler.jsonc.
 * @param {string} sqlFile The file.
 * @param {D1Options} [options] The folder of a local database, and another
 *   wrangler for a test.
 * @returns {Promise<unknown>} What wrangler printed as JSON.
 * @throws {Error} When it fails; the message says nothing of what wrangler said.
 */
export async function d1Execute(target, database, sqlFile, options = {}) {
  if (!Object.hasOwn(TARGETS, target)) throw new Error('unknown target of a database');
  if (!/^[a-z][a-z0-9-]*$/.test(database)) throw new Error('not the name of a database');
  const { env, remote } = TARGETS[target];
  const { persistTo, entry = wranglerEntry() } = options;
  if (remote && persistTo !== undefined)
    throw new Error(`persistTo is for a database on this computer, not for ${target}`);
  const text = remote ? readFileSync(sqlFile, 'utf8') : '';
  if (text.length > MAX_COMMAND) throw new Error(`the SQL is too long for ${target}`);
  const { code, out } = await runNode([
    entry,
    'd1',
    'execute',
    database,
    `--env=${env}`,
    ...(remote
      ? ['--remote', `--command=${text}`]
      : [
          '--local',
          ...(persistTo === undefined ? [] : [`--persist-to=${persistTo}`]),
          `--file=${sqlFile}`,
        ]),
    '--json',
    '--yes',
  ]);
  const what = `on ${database} (${target})`;
  if (code !== 0) throw new Error(`wrangler d1 execute failed ${what} with exit code ${code}`);
  try {
    return JSON.parse(out);
  } catch {
    // The error would quote the text.
  }
  throw new Error(`wrangler d1 execute gave no JSON ${what}`);
}

/**
 * Runs SQL from a file that is gone afterwards.
 *
 * @param {string} sql The statements.
 * @param {(sqlFile: string) => Promise<unknown>} execute Runs the file, as d1Execute does.
 * @returns {Promise<Record<string, unknown>[]>} The rows of the last statement; none when the answer is
 *   something else.
 */
export async function runSql(sql, execute) {
  const folder = mkdtempSync(join(tmpdir(), 'pitchkin-sql-'));
  try {
    const file = join(folder, 'statements.sql');
    writeFileSync(file, sql);
    const answer = await execute(file);
    const last = Array.isArray(answer) ? answer.at(-1) : undefined;
    return Array.isArray(last?.results) ? last.results : [];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Applies the migrations of a database on this computer that it does not have yet.
 *
 * @param {'local' | 'e2e'} target Which copy of the database.
 * @param {string} database Its name in wrangler.jsonc.
 * @param {D1Options} [options] The folder of the database, and another wrangler for a test.
 * @returns {Promise<void>}
 * @throws {Error} When one fails, with what wrangler said: a migration holds nothing private.
 */
export async function d1Migrate(target, database, { persistTo, entry = wranglerEntry() } = {}) {
  const { env, remote } = TARGETS[target];
  if (remote) throw new Error('this applies migrations on this computer only');
  const { code, out, errors } = await runNode([
    entry,
    'd1',
    'migrations',
    'apply',
    database,
    `--env=${env}`,
    '--local',
    ...(persistTo === undefined ? [] : [`--persist-to=${persistTo}`]),
  ]);
  if (code !== 0)
    throw new Error(`The migrations of ${database} failed.\n${out.trim()}\n${errors.trim()}`);
}

/**
 * Builds the Worker as a deploy would and sends it nowhere.
 *
 * @param {string} environment The environment of wrangler.jsonc; production has the empty name.
 * @param {string} folder Where the bundle goes.
 * @param {{ metafile?: string }} [options] A file that gets the list of the modules in the bundle.
 * @returns {Promise<string>} What wrangler printed, the sizes among it.
 * @throws {Error} When it fails, with what wrangler said: a build holds nothing private.
 */
export async function buildWorker(environment, folder, { metafile } = {}) {
  const { code, out, errors } = await runNode([
    wranglerEntry(),
    'deploy',
    '--dry-run',
    `--env=${environment}`,
    `--outdir=${folder}`,
    ...(metafile === undefined ? [] : [`--metafile=${metafile}`]),
  ]);
  if (code !== 0) throw new Error(`The Worker does not build.\n${out.trim()}\n${errors.trim()}`);
  return out;
}
