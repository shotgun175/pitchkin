// Marks the databases of an environment as its own, so that a Worker bound to the wrong one refuses to
// work, and adds the receipt slots. It writes no secret, and running it again changes nothing.
//
//   node scripts/db-seed-meta.mjs [--env <dev|e2e|staging|production>] [--slots 1,2] [--persist-to <folder>]
//
// Without --slots it marks the ledger only; a slot's database needs its migrations first. --persist-to is
// for a database on this computer that is not in the usual folder.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { isMain } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';
import { d1Execute, runSql } from './lib/wrangler.mjs';

/** @typedef {import('./lib/wrangler.mjs').D1Target} D1Target */
/** @typedef {import('./lib/wrangler.mjs').Execute} Execute */

const USAGE =
  'Usage: node scripts/db-seed-meta.mjs [--env <dev|e2e|staging|production>] [--slots 1,2] [--persist-to <folder, for dev and e2e>]';

/**
 * Where the databases of each environment are.
 *
 * @type {Map<string, D1Target>}
 */
const TARGETS = new Map([
  ['dev', 'local'],
  ['e2e', 'e2e'],
  ['staging', 'staging'],
  ['production', 'production'],
]);

/** What a value must look like before it is written into SQL. */
const PATTERNS = {
  environment: /^(?:dev|staging|prod)$/,
  firebase_issuer: /^https:\/\/securetoken\.google\.com\/[a-z0-9-]+$/,
  app_origin: /^(?:https:\/\/[a-z0-9.-]+|http:\/\/localhost:\d{1,5})$/,
};

/** Writes the marks that are missing, but none when one that is there says something else; then reads them. */
const MARK_LEDGER = `INSERT OR IGNORE INTO meta (key, value)
SELECT c.column1, c.column2 FROM (VALUES ('environment', '<environment>'),
  ('firebase_issuer', '<firebase_issuer>'), ('app_origin', '<app_origin>')) AS c
WHERE NOT EXISTS (SELECT 1 FROM meta WHERE (key = 'environment' AND value <> '<environment>')
  OR (key = 'firebase_issuer' AND value <> '<firebase_issuer>') OR (key = 'app_origin' AND value <> '<app_origin>'));
SELECT key, value FROM meta WHERE key IN ('environment', 'firebase_issuer', 'app_origin');
`;
/** Marks a receipt database that has no mark yet; then reads its marks. There may be one only. */
const MARK_SLOT = `INSERT OR IGNORE INTO slot_meta (environment, slot)
SELECT '<environment>', <slot> WHERE NOT EXISTS (SELECT 1 FROM slot_meta);
SELECT environment, slot FROM slot_meta;
`;
/** Adds a slot; one that is there keeps its state. */
const ADD_SLOT = `INSERT OR IGNORE INTO receipt_slots (slot, binding, status, created_at)
VALUES (<slot>, 'RECEIPTS_<slot>', '<status>', 1000 * unixepoch());
`;
/** Reads which database each slot of the ledger is in. */
const READ_SLOTS = 'SELECT slot, binding FROM receipt_slots;\n';

/**
 * Puts values into SQL.
 *
 * @param {string} sql The statement, with a <name> for each value.
 * @param {Record<string, string | number>} values Values that were checked.
 * @returns {string} The statement.
 */
function fill(sql, values) {
  return sql.replace(/<([a-z_]+)>/g, (_, name) => String(values[name]));
}

/**
 * Reads the settings of an environment out of wrangler.jsonc.
 *
 * @param {string} root The repository root.
 * @param {string} env The environment.
 * @returns {{ marks: Record<keyof typeof PATTERNS, string>, databases: Map<string, string> }} What marks
 *   its ledger, and the names of its databases by binding.
 */
export function readEnvironment(root, env) {
  const text = readFileSync(join(root, 'wrangler.jsonc'), 'utf8');
  const { config } = ts.parseConfigFileTextToJson('wrangler.jsonc', text);
  const { vars, d1_databases: list } = env === 'production' ? config : config.env[env];
  const marks = {
    environment: vars.ENVIRONMENT,
    firebase_issuer: `https://securetoken.google.com/${vars.FIREBASE_PROJECT_ID}`,
    app_origin: vars.APP_ORIGIN,
  };
  for (const [key, pattern] of Object.entries(PATTERNS))
    if (!pattern.test(marks[/** @type {keyof typeof PATTERNS} */ (key)]))
      throw new Error(`wrangler.jsonc has no good ${key} for ${env}.`);
  /** @type {{ binding: string, database_name: string }[]} */
  const databases = list;
  return {
    marks,
    databases: new Map(databases.map((each) => [each.binding, each.database_name])),
  };
}

/** What is wrong with a database that says it is of another environment. */
const belongs = (/** @type {unknown} */ environment) =>
  `This database belongs to ${PATTERNS.environment.test(String(environment)) ? environment : 'another environment'}.`;

/**
 * Marks the ledger and the receipt databases of an environment, and then adds the slots to the ledger. So
 * the Worker never hears of a slot whose database is another one.
 *
 * @param {{ env: string, slots: readonly number[], persistTo?: string, root?: string }} what The
 *   environment, the slots, the folder of a database on this computer, and another repository for a test.
 * @param {Execute} [execute] Runs a file of SQL.
 * @returns {Promise<void>}
 * @throws {Error} When a database is of another environment or slot, or wrangler fails.
 */
export async function seedMeta({ env, slots, persistTo, root = ownRoot() }, execute = d1Execute) {
  const target = TARGETS.get(env);
  if (target === undefined) throw new Error('unknown environment');
  const { marks, databases } = readEnvironment(root, env);
  /** @param {string} binding @returns {string} */
  const databaseOf = (binding) => {
    const name = databases.get(binding);
    if (name === undefined) throw new Error(`wrangler.jsonc has no ${binding} for ${env}.`);
    return name;
  };
  /** @param {string} database @param {string} sql */
  const run = (database, sql) =>
    runSql(sql, (file) =>
      execute(target, database, file, persistTo === undefined ? {} : { persistTo }),
    );
  const ledger = databaseOf('LEDGER');
  const receipts = slots.map((slot) => ({ slot, database: databaseOf(`RECEIPTS_${slot}`) }));

  const found = new Map(
    (await run(ledger, fill(MARK_LEDGER, marks))).map((row) => [row['key'], row['value']]),
  );
  if (found.get('environment') !== marks.environment)
    throw new Error(belongs(found.get('environment')));
  for (const [key, value] of Object.entries(marks))
    if (found.get(key) !== value)
      throw new Error(
        `This database belongs to ${marks.environment}, but its ${key} is not the one in wrangler.jsonc.`,
      );

  for (const { slot, database } of receipts) {
    const rows = await run(database, fill(MARK_SLOT, { environment: marks.environment, slot }));
    const other = rows.find((row) => row['environment'] !== marks.environment);
    if (other !== undefined) throw new Error(belongs(other['environment']));
    if (rows.length !== 1 || rows[0]?.['slot'] !== slot)
      throw new Error(`The database of slot ${slot} says that it is another slot.`);
  }
  if (slots.length === 0) return;
  const add = slots.map((slot) =>
    fill(ADD_SLOT, { slot, status: slot === 1 ? 'active' : 'standby' }),
  );
  const bindings = new Map(
    (await run(ledger, `${add.join('')}${READ_SLOTS}`)).map((row) => [row['slot'], row['binding']]),
  );
  for (const slot of slots)
    if (bindings.get(slot) !== `RECEIPTS_${slot}`)
      throw new Error(`The ledger has another database for slot ${slot}.`);
}

/**
 * Reads the arguments that this script and db-local.mjs share.
 *
 * @param {string[]} args The arguments of the command.
 * @returns {{ env: string, slots: number[] | undefined, persistTo: string | undefined } | null} Null when
 *   they cannot be read. A folder is always on this computer.
 */
export function readArgs(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        env: { type: 'string', default: 'dev' },
        slots: { type: 'string' },
        'persist-to': { type: 'string' },
      },
    }));
  } catch {
    return null;
  }
  const { env, slots: list, 'persist-to': folder } = values;
  if (!TARGETS.has(env)) return null;
  if (folder !== undefined && (folder === '' || !['dev', 'e2e'].includes(env))) return null;
  if (list !== undefined && !/^[1-9]\d?(?:,[1-9]\d?)*$/.test(list)) return null;
  const slots = list?.split(',').map(Number);
  if (new Set(slots).size !== (slots ?? []).length) return null;
  return { env, slots, persistTo: folder === undefined ? undefined : resolve(folder) };
}

/**
 * Runs the command.
 *
 * @param {string[]} args The arguments of the command.
 * @param {{ execute?: Execute, print?: (line: string) => void }} [parts] What a test puts in the place of
 *   wrangler and the terminal.
 * @returns {Promise<number>} The exit code.
 */
export async function main(args, { execute, print = (line) => console.log(line) } = {}) {
  const read = readArgs(args);
  if (read === null) {
    print(USAGE);
    return 2;
  }
  const { env, slots = [], persistTo } = read;
  try {
    await seedMeta({ env, slots, persistTo }, execute);
    print(`The databases of ${env} are marked; slots: ${slots.join(', ') || 'none'}.`);
    return 0;
  } catch (error) {
    print(error instanceof Error ? error.message : 'It failed.');
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
