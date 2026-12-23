// Makes the invite of an environment's first account, which becomes the owner's.
//
//   node scripts/owner-invite.mjs --env <local|staging|production>
//
// Only the hash of the secret goes to the database. The link is shown once, in this terminal: open it
// and add a passkey within one hour. Running it again replaces a link that was not used yet and starts the
// hour again. Once the owner exists, it refuses. For staging and production only the owner runs it.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { d1Execute } from './lib/wrangler.mjs';

/** @typedef {import('./lib/wrangler.mjs').D1Target} D1Target */
/** @typedef {(target: D1Target, database: string, sqlFile: string) => Promise<unknown>} Execute */

const USAGE = 'Usage: node scripts/owner-invite.mjs --env <local|staging|production>';
const EXISTS = 'The owner account already exists.';
const DATABASE = 'pitchkin-ledger';
/**
 * What the ledger of each environment calls itself.
 *
 * @type {Map<string, { target: D1Target, environment: string }>}
 */
const ENVIRONMENTS = new Map([
  ['local', { target: 'local', environment: 'dev' }],
  ['staging', { target: 'staging', environment: 'staging' }],
  ['production', { target: 'production', environment: 'prod' }],
]);

/** A SHA-256 as base64url, the one value that is written into SQL here. */
const HASH = /^[A-Za-z0-9_-]{43}$/;
/** An address the app may have: https, or this computer. */
const ORIGIN = /^(?:https:\/\/[a-z0-9.-]+|http:\/\/localhost:\d{1,5})$/;

const READ = `SELECT key, value FROM meta
WHERE key IN ('environment', 'app_origin', 'owner_setup_done', 'owner_invite_hash');
`;
/**
 * Stores the hash and, in milliseconds, when the link ends: an hour from now by the clock of the database,
 * which this computer's may not agree with. It stores neither when the owner came to be since it was asked.
 */
const STORE = `INSERT INTO meta (key, value)
SELECT c.column1, c.column2 FROM (VALUES ('owner_invite_hash', '<hash>'),
  ('owner_invite_until', CAST(1000 * (unixepoch() + 3600) AS TEXT))) AS c
WHERE NOT EXISTS (SELECT 1 FROM meta WHERE key = 'owner_setup_done')
ON CONFLICT (key) DO UPDATE SET value = excluded.value;
`;

/**
 * Reads the meta rows out of what the last statement answered.
 *
 * @param {unknown} answer What wrangler printed.
 * @returns {Map<string, string>} The values by key; empty when the answer is something else.
 */
function metaOf(answer) {
  const last = /** @type {{ results?: unknown } | undefined} */ (
    Array.isArray(answer) ? answer.at(-1) : undefined
  );
  const rows = Array.isArray(last?.results) ? last.results : [];
  return new Map(rows.map((row) => [String(row?.key), String(row?.value)]));
}

/**
 * Runs SQL from a file that is gone afterwards.
 *
 * @param {Execute} execute Runs a file.
 * @param {D1Target} target Which copy of the database.
 * @param {string} sql The statements; the last one reads the meta rows.
 * @returns {Promise<Map<string, string>>} The meta rows.
 */
async function runSql(execute, target, sql) {
  const folder = mkdtempSync(join(tmpdir(), 'pitchkin-owner-'));
  try {
    const file = join(folder, 'owner-invite.sql');
    writeFileSync(file, sql);
    return metaOf(await execute(target, DATABASE, file));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Makes the invite and shows its link.
 *
 * @param {string[]} args The arguments of the command.
 * @param {{ execute?: Execute, print?: (line: string) => void, random?: (bytes: number) => Buffer, terminal?: boolean }} [parts]
 *   What a test puts in the place of wrangler, the terminal and chance.
 * @returns {Promise<number>} The exit code.
 */
export async function main(args, parts = {}) {
  const {
    execute = d1Execute,
    print = (line) => console.log(line),
    random = randomBytes,
    terminal = process.stdout.isTTY === true,
  } = parts;
  const [flag, name = '', ...rest] = args;
  const chosen = ENVIRONMENTS.get(name);
  if (flag !== '--env' || chosen === undefined || rest.length > 0) {
    print(USAGE);
    return 2;
  }
  if (!terminal) {
    print('Run this in a terminal of your own: a file or a log would keep the link.');
    return 1;
  }
  const { target, environment } = chosen;
  try {
    const meta = await runSql(execute, target, READ);
    const origin = meta.get('app_origin') ?? '';
    if (meta.get('environment') !== environment || !ORIGIN.test(origin)) {
      print(`The database of ${name} is not set up, or it belongs to another environment.`);
      return 1;
    }
    if (meta.has('owner_setup_done')) {
      print(EXISTS);
      return 1;
    }
    const secret = random(32).toString('base64url');
    const hash = createHash('sha256').update(secret).digest('base64url');
    if (!HASH.test(hash)) throw new Error('the hash is not one');
    const after = await runSql(execute, target, STORE.replace('<hash>', hash) + READ);
    if (after.has('owner_setup_done')) {
      print(EXISTS);
      return 1;
    }
    if (after.get('owner_invite_hash') !== hash) {
      print('The invite was not stored. Try again.');
      return 1;
    }
    print('Open this link and add a passkey. It works once, for one hour, and is not shown again:');
    print(`${origin}/i/owner#${secret}`);
    return 0;
  } catch (error) {
    // No error that comes here quotes the SQL or the secret.
    print(error instanceof Error ? error.message : 'It failed.');
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
