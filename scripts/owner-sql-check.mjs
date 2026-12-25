// What the routes of the owner may read. The owner runs the servers, but in the app sees no group. The
// database of such a route runs only the statements that the route names, and they all stand in one
// list; this check holds that list against what the owner may see. SQLite itself says, with the real
// schema, what each statement reads and which column each part of its answer comes from, so joins and
// subqueries hide nothing. Whatever the check cannot read is a problem.
//
// It also counts, file by file, the words with which code asks who the owner is or opens a database, so
// that no other route does the owner's work and no handler finds a way round its database.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { isMain, report } from './lib/cli.mjs';
import { repoRoot } from './lib/git.mjs';
import { migrationFiles, shapeOf, splitStatements } from './lib/sql.mjs';
import { MIGRATION_SETS } from './migration-lint.mjs';

/** The list of the owner's statements. */
const STATEMENTS = 'packages/db/src/owner-statements.ts';
/** The code of the Worker, and the file in it that declares the routes. */
const WORKER = 'apps/worker/src';
const ROUTES = 'routes.ts';

/** The columns that the owner's screens may show. Everything else is refused. */
export const MAY_SHOW = {
  accounts: ['id', 'display_name', 'role', 'status', 'created_at', 'invited_by'],
  devices: ['kind', 'ops_day', 'ops_n'],
  groups: ['id', 'kind', 'created_at', 'last_activity_at', 'deleted_at', 'purge_after'],
  invites: ['id', 'created_by', 'created_at', 'expires_at', 'used_at', 'used_by', 'revoked_at'],
  jobs: ['kind'],
  receipt_slots: [...['slot', 'binding', 'status', 'bytes_used', 'file_count', 'created_at']],
  usage_daily: ['day', 'metric', 'value'],
};
/** The tables whose rows may be counted: those above, and two of which only the count is shown. */
const MAY_COUNT = new Set([...Object.keys(MAY_SHOW), 'guest_grants', 'seats']);
/** The columns that may choose what is counted, and are never shown. */
const MAY_CHOOSE = new Set([
  'guest_grants.group_id',
  'guest_grants.revoked_at',
  'seats.group_id',
  'seats.status',
]);
/** The columns that a change may read to find its rows, and that are never shown. */
const MAY_FIND = new Set([
  'accounts.event_seq',
  'accounts.session_epoch',
  'devices.account_id',
  'devices.id',
  'guest_grants.device_id',
  'invites.created_by',
]);
/** The columns that a change may set, the tables it may add rows to, and those it may delete rows of. */
const MAY_SET = new Set([
  'accounts.event_seq',
  'accounts.rev',
  'accounts.session_epoch',
  'accounts.status',
  'accounts.updated_at',
  'devices.revoked_at',
  'guest_grants.revoked_at',
  'invites.revoked_at',
]);
const MAY_ADD = new Set(['account_events']);
const MAY_DELETE = new Set(['devices', 'guest_grants', 'invites']);
/** The tables that no change may take a value from: it could be kept where a later answer shows it. */
const HIDDEN = ['guest_grants', 'seats'];
/** What a change may find its rows by, and must not write anywhere: which phone is whose. */
const NEVER_KEPT = ['devices.id', 'devices.account_id', 'guest_grants.device_id'];
/** The tables of which a change sets only when something ended, which no answer and no phone gets. */
const ENDINGS = ['devices', 'guest_grants'];
/** What may be shown only in a form that says less, which nothing makes yet. */
const NOT_AS_IT_IS = new Map([
  ['accounts.email', 'masked'],
  ['devices.id', 'as a hash'],
  ['devices.last_seen_at', 'to the day'],
]);

/** What a statement that only counts the rows of a table reads of it. */
const COUNT = 'count';

/** What a statement may ask of SQLite. */
const MAY_DO = new Set([
  constants.SQLITE_DELETE,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_INSERT,
  constants.SQLITE_READ,
  constants.SQLITE_SELECT,
  constants.SQLITE_UPDATE,
]);

/** Says whether an answer may show a column or a count. @param {string} pair @returns {boolean} */
function mayShow(pair) {
  const [table = '', column = ''] = pair.split('.');
  if (column === COUNT) return MAY_COUNT.has(table);
  return Object.entries(MAY_SHOW).some(
    ([name, columns]) => name === table && columns.includes(column),
  );
}

/**
 * @typedef {object} Reading
 * @property {string[]} reads Each column it reads as table.column; table.count where it reads none.
 * @property {string[]} shows What its answer is made of, in the same form.
 * @property {{ kind: 'sets' | 'adds rows to' | 'deletes rows of', what: string }[]} changes What it
 *   changes: each column it sets as table.column, or the table.
 * @property {boolean} nested Whether it reads through a SELECT, which for a change is one inside it.
 */

/** Reads the SQL statements with the real schema. */
export class SqlReader {
  /** @param {string[]} migrations The texts of the migrations, oldest first. */
  constructor(migrations) {
    this.db = new DatabaseSync(':memory:');
    if (typeof this.db.setAuthorizer !== 'function')
      throw new Error('this check needs Node 24.10 or newer, as .nvmrc says');
    for (const text of migrations) this.db.exec(text);
    /** @type {Map<string, string[]>} */
    this.tables = new Map(
      this.db
        .prepare(
          "SELECT m.name AS name, c.name AS col FROM sqlite_master m, pragma_table_info(m.name) c WHERE m.type = 'table'",
        )
        .all()
        .reduce((tables, { name, col }) => {
          const columns = tables.get(String(name)) ?? [];
          return tables.set(String(name), [...columns, String(col)]);
        }, new Map()),
    );
  }

  /**
   * Reads a statement.
   *
   * @param {string} sql The statement.
   * @returns {Reading} What it does.
   * @throws {Error} When it is not one plain statement that says all it shows.
   */
  read(sql) {
    if (splitStatements(sql).length !== 1) throw new Error('not one statement');
    const shape = shapeOf(sql);
    if (/--|\/\*/.test(sql)) throw new Error('it has a comment');
    // A name in quotes can look like a count.
    if (/["`[]/.test(shape)) throw new Error('it has a name in quotes');
    // SQLite tells the origin of the first part alone.
    if (/\b(?:UNION|INTERSECT|EXCEPT)\b/.test(shape)) throw new Error('it joins two answers');
    if (/(?:\b(?:SELECT|DISTINCT|ALL|RETURNING)|[,.])\s*\*/.test(shape))
      throw new Error('it takes all columns with *');

    /** @type {Map<string, Set<string>>} */
    const seen = new Map();
    /** @type {Map<string, Reading['changes'][number]>} */
    const changes = new Map();
    let nested = false;
    /** @type {string | null} */
    let refused = null;
    this.db.setAuthorizer((action, table, column) => {
      if (!MAY_DO.has(action)) refused = 'it does more than read and change rows';
      if (action === constants.SQLITE_READ && table !== null) {
        if (this.tables.has(table))
          seen.set(table, (seen.get(table) ?? new Set()).add(column ?? ''));
        else if (/^(?:sqlite|pragma|dbstat)/i.test(table)) refused = `it reads ${table}`;
      } else if (action === constants.SQLITE_SELECT) nested = true;
      else if (action === constants.SQLITE_UPDATE)
        changes.set(`${table}.${column}`, { kind: 'sets', what: `${table}.${column}` });
      else if (action === constants.SQLITE_INSERT)
        changes.set(`+${table}`, { kind: 'adds rows to', what: String(table) });
      else if (action !== constants.SQLITE_FUNCTION)
        changes.set(`-${table}`, { kind: 'deletes rows of', what: String(table) });
      return constants.SQLITE_OK;
    });
    /** @type {import('node:sqlite').StatementColumnMetadata[]} */
    let columns;
    try {
      columns = this.db.prepare(sql).columns();
    } finally {
      this.db.setAuthorizer(null);
    }
    if (refused !== null) throw new Error(refused);

    const reads = [...seen].flatMap(([table, names]) => {
      const named = [...names].filter((name) => name !== '');
      return (named.length > 0 ? named : [COUNT]).map((name) => `${table}.${name}`);
    });
    const shows = new Set(
      columns.flatMap(({ table, column }) => (table === null ? [] : [`${table}.${column}`])),
    );
    const made = columns.filter(({ table }) => table === null).map(({ name }) => name);
    if (made.includes('count(*)')) {
      const shown = new Set([...shows].map((pair) => pair.split('.')[0]));
      const counted = [...seen.keys()].filter((table) => !shown.has(table));
      for (const table of counted.length > 0 ? counted : seen.keys())
        shows.add(`${table}.${COUNT}`);
    }
    // Of what else is worked out, SQLite does not say from what: so from anything that is read.
    if (made.some((name) => name !== 'count(*)')) for (const pair of reads) shows.add(pair);
    return { reads, shows: [...shows], changes: [...changes.values()], nested };
  }
}

/**
 * Says what is wrong with a list of the owner's statements.
 *
 * @param {Record<string, { sql: string, shows: readonly string[] }>} statements The list.
 * @param {SqlReader} reader Reads the statements.
 * @returns {string[]} Problems.
 */
export function statementProblems(statements, reader) {
  return Object.entries(statements).flatMap(([name, { sql, shows }]) => {
    /** @type {Reading} */
    let reading;
    try {
      reading = reader.read(sql);
    } catch (error) {
      return [`${name}: cannot be read: ${error instanceof Error ? error.message : String(error)}`];
    }
    /** @type {string[]} */
    const problems = [];
    for (const pair of reading.shows) {
      const form = NOT_AS_IT_IS.get(pair);
      if (form !== undefined)
        problems.push(`${name}: shows ${pair}, which may be shown only ${form}`);
      else if (!mayShow(pair)) problems.push(`${name}: shows ${pair}, which the owner may not see`);
      else if (!shows.includes(pair))
        problems.push(`${name}: shows ${pair}, which it does not say`);
    }
    for (const pair of shows)
      if (!reading.shows.includes(pair))
        problems.push(`${name}: says ${pair}, which it does not show`);
    for (const pair of reading.reads) {
      const found = reading.changes.length > 0 && MAY_FIND.has(pair);
      if (!reading.shows.includes(pair) && !mayShow(pair) && !MAY_CHOOSE.has(pair) && !found)
        problems.push(`${name}: reads ${pair}, which no statement of the owner may`);
    }
    for (const { kind, what } of reading.changes) {
      if (kind === 'sets' && !MAY_SET.has(what))
        problems.push(`${name}: sets ${what}, which no statement of the owner may`);
      if (kind === 'adds rows to' && !MAY_ADD.has(what)) problems.push(`${name}: ${kind} ${what}`);
      if (kind === 'deletes rows of' && !MAY_DELETE.has(what))
        problems.push(`${name}: ${kind} ${what}`);
    }
    if (reading.changes.length > 0)
      for (const table of HIDDEN) {
        // A change may find its own rows in such a table, and read no other.
        const own = reading.changes.some(({ what }) => what.split('.')[0] === table);
        const isRead = reading.reads.some((pair) => pair.startsWith(`${table}.`));
        if (isRead && (reading.nested || !own))
          problems.push(`${name}: changes rows by what ${table} holds`);
      }
    const keeps = reading.changes.some(
      ({ kind, what }) =>
        kind === 'adds rows to' || (kind === 'sets' && !ENDINGS.includes(what.split('.')[0] ?? '')),
    );
    for (const pair of keeps ? reading.reads : [])
      if (NEVER_KEPT.includes(pair))
        problems.push(`${name}: could keep ${pair} where somebody sees it`);
    return problems;
  });
}

/**
 * The words with which code asks whether somebody is the owner, or opens a database, and how often each
 * file of the Worker has them: a name as it is, a text in quotes. A handler that is not on this list does neither.
 *
 * @type {Record<string, Record<string, number>>}
 */
const WORDS = {
  "'owner'": {
    'auth/invite.ts': 1,
    'auth/session.ts': 3,
    'auth/signup.ts': 1,
    'handlers/auth.ts': 1,
    'jobs/owner-alert.ts': 1,
    'mw/level.ts': 3,
    'mw/pipeline.ts': 1,
    'route.ts': 1,
  },
  "'role'": {},
  role: { 'auth/session.ts': 3, 'auth/signup.ts': 1, 'handlers/auth.ts': 1, 'mw/level.ts': 1 },
  // The row of meta that holds the owner's account, by both of its names in the code.
  OWNER: { 'auth/invite.ts': 2, 'jobs/owner-alert.ts': 2, 'jobs/push.ts': 2 },
  OWNER_DONE: { 'auth/invite.ts': 3, 'auth/signup.ts': 2 },
  "'owner_setup_done'": { 'auth/invite.ts': 1, 'jobs/push.ts': 1 },
  LEDGER: { 'deps.ts': 1 },
  makeDeps: { 'deps.ts': 1, 'index.ts': 2, 'mw/pipeline.ts': 2 },
  d1Db: { 'deps.ts': 2, 'ports/blob-store.ts': 2, 'ports/db.ts': 1 },
  "'cloudflare:workers'": {},
};

/**
 * Counts the words in a file, in names and in whole texts.
 *
 * @param {string} path The path of the file in the Worker's code.
 * @param {string} text Its text.
 * @returns {Map<string, number>} How often it has each word.
 */
function wordsOf(path, text) {
  /** @type {Map<string, number>} */
  const found = new Map();
  /** @param {ts.Node} node @returns {void} */
  const look = (node) => {
    let word = ts.isIdentifier(node) ? node.text : '';
    if (ts.isStringLiteralLike(node)) word = `'${node.text}'`;
    const { parent } = node;
    // The level of a route, in the list of the routes: the pipeline sees to those.
    const level =
      path === ROUTES &&
      ts.isStringLiteral(node) &&
      ts.isPropertyAssignment(parent) &&
      parent.initializer === node &&
      parent.name.getText() === 'auth';
    if (Object.hasOwn(WORDS, word) && !level) found.set(word, (found.get(word) ?? 0) + 1);
    ts.forEachChild(node, look);
  };
  look(ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true));
  return found;
}

/**
 * Finds the files that ask who the owner is, or open a database, other than the check knows.
 *
 * @param {{ path: string, text: string }[]} files The code of the Worker.
 * @param {Record<string, Record<string, number>>} [known] How often each file has each word.
 * @returns {string[]} Problems.
 */
export function wordProblems(files, known = WORDS) {
  const found = new Map(files.map(({ path, text }) => [path, wordsOf(path, text)]));
  return Object.entries(known).flatMap(([word, counts]) =>
    [...new Set([...found.keys(), ...Object.keys(counts)])].flatMap((path) => {
      const [is, was] = [found.get(path)?.get(word) ?? 0, counts[path] ?? 0];
      return is === was
        ? []
        : [
            `${path} has ${word} ${is} times, not ${was}: see that no handler goes round the check of the owner or of its database, then write the number in WORDS`,
          ];
    }),
  );
}

/**
 * Checks the owner's statements of a repository, and the code of its Worker.
 *
 * @param {string} root The repository root.
 * @returns {Promise<{ statements: number, problems: string[] }>} How many there are, and what is wrong.
 */
export async function checkOwnerSql(root) {
  const list = join(root, STATEMENTS);
  if (!existsSync(list)) return { statements: 0, problems: [`${STATEMENTS} is missing`] };
  const { OWNER_STATEMENTS: statements } = await import(pathToFileURL(list).href);
  const reader = new SqlReader(
    MIGRATION_SETS.flatMap((set) => migrationFiles(root, set).map(({ text }) => text)),
  );
  const files = readdirSync(join(root, WORKER), { recursive: true, encoding: 'utf8' })
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => /\.[cm]?tsx?$/.test(path))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(root, WORKER, path), 'utf8') }));
  return {
    statements: Object.keys(statements).length,
    problems: [...statementProblems(statements, reader), ...wordProblems(files)],
  };
}

if (isMain(import.meta.url)) {
  const { statements, problems } = await checkOwnerSql(repoRoot());
  report('owner-sql', problems, ` (${statements} statement${statements === 1 ? '' : 's'})`);
}
