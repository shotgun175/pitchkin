// The migration lint (spec 10.10, 12.4, S5): every migration of every set, read as text.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { repoRoot } from './lib/git.mjs';
import { classify, MIGRATION_NAME, migrationFiles, splitStatements } from './lib/sql.mjs';

/** Tables whose rows are many: indexing them, or updating or deleting without WHERE, costs a day's writes (S5). */
export const HOT_TABLES = ['ops', 'entities', 'files', 'blobs', 'seats', 'devices'];

/** Deleting an account, or replacing it, deletes its devices too, which signs people out. */
const CASCADING_TABLE = 'accounts';

/** The migration sets; receipts has no folder until plan 1d writes its migration. */
export const MIGRATION_SETS = ['ledger', 'receipts'];

/** A dated plan that checks the day's write headroom (S5), written as a comment in the migration. */
const WRITE_PLAN = /^--\s*write-plan:\s*\d{4}-\d{2}-\d{2}\s+\S/m;

/** The last statement of every migration: it records the file's own number (spec 7.1). */
const SCHEMA_VERSION =
  /^INSERT INTO meta \(key, value\) VALUES \('schema_version', '(\d+)'\) ON CONFLICT \(key\) DO UPDATE SET value = excluded\.value$/i;

/**
 * Says what is wrong with a column that ALTER TABLE adds. SQLite takes several kinds on an empty
 * table and refuses them once the table has rows, so the tests would pass and the deploy would fail.
 *
 * @param {import('./lib/sql.mjs').NewColumn} column The column.
 * @returns {string | null} The problem, or null.
 */
function newColumnProblem(column) {
  if (column.unread !== null)
    return `a new column cannot have "${column.unread}"; rows that exist could break it, so give it a type, NULL or NOT NULL, a DEFAULT and REFERENCES at most (spec 10.10)`;
  if (column.fallback === 'expression')
    return "a new column's DEFAULT must be a plain value; SQLite refuses CURRENT_TIMESTAMP or an expression once the table has rows (spec 10.10)";
  if (column.notNull && column.fallback !== 'value')
    return 'a NOT NULL column needs a DEFAULT other than NULL; new columns are nullable or defaulted (spec 10.10)';
  if (column.references && column.fallback === 'value')
    return 'a new column with REFERENCES cannot have a DEFAULT; SQLite refuses it once the table has rows (spec 10.10)';
  return null;
}

/**
 * Says whether a statement can write a row, or an index entry, per row of a table with many rows
 * (S5), or delete every account. SQLite deletes a table's rows before it drops the table, and
 * REPLACE deletes each row it conflicts with.
 *
 * @param {import('./lib/sql.mjs').StatementInfo} statement The statement.
 * @param {(table: string | null) => boolean} isNew Says whether this file is the first to create a table.
 * @returns {string | null} The table that needs a write plan, or null.
 */
function wholeTableWrite(statement, isNew) {
  const { kind, table, everyRow, replaces, reads } = statement;
  const hot = table !== null && HOT_TABLES.includes(table) ? table : null;
  if (kind === 'create_index') return isNew(table) ? null : hot;
  if (kind === 'drop_column') return hot;
  if (
    table === CASCADING_TABLE &&
    (kind === 'drop_table' || ((kind === 'delete' || replaces) && everyRow))
  )
    return table;
  if (kind === 'drop_table') return hot;
  if (kind === 'insert' && everyRow)
    return hot ?? HOT_TABLES.find((name) => reads.includes(name)) ?? null;
  return everyRow ? hot : null;
}

/**
 * Lints one migration file.
 *
 * @param {string} set The migration set, such as ledger.
 * @param {string} name The file name.
 * @param {string} text The file's text.
 * @param {'unverified' | 'atomic' | 'partial'} apply What smoke item 14 found about D1 applying a file.
 * @param {Set<string>} [earlier] The tables that earlier files of the set create.
 * @returns {string[]} Problems, each starting with set/name.
 */
export function lintFile(set, name, text, apply, earlier = new Set()) {
  const where = `${set}/${name}`;
  /** @type {string[]} */
  const problems = [];
  const number = MIGRATION_NAME.exec(name)?.[1];
  if (number === undefined)
    problems.push(`${where}: name it NNNN_words.sql with four digits and lower-case words`);
  const contract = name.endsWith('_contract.sql');
  const planned = WRITE_PLAN.test(text);
  const statements = splitStatements(text).map(classify);
  const created = createdTables(text);
  const written = new Set(
    statements.filter((s) => ['insert', 'update', 'delete'].includes(s.kind)).map((s) => s.table),
  );
  for (const statement of statements) {
    const first = statement.shape.split(' ').slice(0, 4).join(' ');
    if (statement.kind === 'other') {
      problems.push(
        `${where}: "${first}" is not a statement the lint can read; write it another way, or teach scripts/lib/sql.mjs to read it (spec 10.10)`,
      );
      continue;
    }
    if (statement.kind.startsWith('drop_') && !contract) {
      problems.push(
        `${where}: "${first}" drops something; only a *_contract.sql file of a later release may (spec 10.10)`,
      );
    }
    if (statement.kind === 'rename' && !contract) {
      problems.push(
        `${where}: "${first}" renames something; only a *_contract.sql file may (spec 10.10)`,
      );
    }
    const columnProblem = statement.column === null ? null : newColumnProblem(statement.column);
    if (columnProblem !== null) problems.push(`${where}: ${columnProblem}`);
    const manyRows = wholeTableWrite(
      statement,
      (table) => table !== null && created.has(table) && !earlier.has(table),
    );
    if (manyRows !== null && !planned) {
      problems.push(
        `${where}: "${first}" can write a row per ${manyRows} row; add "-- write-plan: YYYY-MM-DD <how the day's write headroom was checked>" or run it as a bulk job (S5)`,
      );
    }
    if (statement.kind === 'transaction') {
      problems.push(
        `${where}: "${first}" controls a transaction; D1 runs each migration itself (spec 10.10)`,
      );
    }
    if (statement.kind === 'trigger')
      problems.push(`${where}: triggers are not used; the Worker enforces the rules (spec 7.1)`);
    // A query that reads what this file also writes can find more rows on the second run.
    const repeatable = statement.guarded && !statement.reads.some((read) => written.has(read));
    if (apply !== 'atomic' && !repeatable) {
      problems.push(
        `${where}: "${first}" is not safe to run twice; until smoke item 14 shows D1 applies a file all or nothing, use IF NOT EXISTS, or an insert with ON CONFLICT that does nothing or only sets x = excluded.x (spec 10.10)`,
      );
    }
  }
  if (set === 'receipts') {
    if (/\bmeta\b/i.test(statements.map((s) => s.text).join('\n')))
      problems.push(`${where}: names meta, which a receipt database does not have (spec 7.4)`);
    return problems;
  }
  const last = statements.at(-1);
  const recorded =
    last === undefined ? undefined : SCHEMA_VERSION.exec(last.text.replace(/\s+/g, ' '))?.[1];
  if (recorded === undefined) {
    problems.push(
      `${where}: end with INSERT INTO meta (key, value) VALUES ('schema_version', '<number>') ON CONFLICT (key) DO UPDATE SET value = excluded.value (spec 7.1)`,
    );
  } else if (
    number !== undefined &&
    Number.parseInt(recorded, 10) !== Number.parseInt(number, 10)
  ) {
    problems.push(
      `${where}: records schema_version ${recorded}; it must record its own number, ${Number.parseInt(number, 10)}`,
    );
  }
  const versionWrites = statements.filter(
    (s) =>
      s.kind === 'insert' && s.table === 'meta' && /'SCHEMA_VERSION'/.test(s.text.toUpperCase()),
  ).length;
  if (versionWrites > 1)
    problems.push(`${where}: writes schema_version ${versionWrites} times; write it once, last`);
  return problems;
}

/**
 * Lists the tables a migration file creates.
 *
 * @param {string} text The file's text.
 * @returns {Set<string>} Their names in lower case.
 */
function createdTables(text) {
  return new Set(
    splitStatements(text)
      .map(classify)
      .filter((statement) => statement.kind === 'create_table')
      .flatMap((statement) => statement.table ?? []),
  );
}

/**
 * Lints a migration set: every file, and numbers that run 1, 2, 3 with no gap or repeat.
 *
 * @param {string} set The set's name.
 * @param {{ name: string, text: string }[]} files Its files in name order.
 * @param {'unverified' | 'atomic' | 'partial'} apply What smoke item 14 found.
 * @returns {string[]} Problems.
 */
export function lintSet(set, files, apply) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const earlier = new Set();
  files.forEach((file, index) => {
    problems.push(...lintFile(set, file.name, file.text, apply, earlier));
    for (const table of createdTables(file.text)) earlier.add(table);
    const number = MIGRATION_NAME.exec(file.name)?.[1];
    if (number !== undefined && Number.parseInt(number, 10) !== index + 1) {
      problems.push(
        `${set}/${file.name}: expected number ${String(index + 1).padStart(4, '0')}; numbers run from 0001 with no gap or repeat`,
      );
    }
  });
  return problems;
}

/**
 * Reads smoke item 14's answer from packages/db/d1-facts.json.
 *
 * @param {string} root The repository root.
 * @returns {'unverified' | 'atomic' | 'partial'} How D1 applies a migration file.
 */
export function migrationApply(root) {
  const facts = JSON.parse(readFileSync(join(root, 'packages', 'db', 'd1-facts.json'), 'utf8'));
  const value = facts.migrationApply;
  if (value === 'unverified' || value === 'atomic' || value === 'partial') return value;
  throw new Error(
    'packages/db/d1-facts.json: migrationApply must be "unverified", "atomic" or "partial"',
  );
}

/**
 * Lints every migration set of the repository.
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function lintRepository(root) {
  const apply = migrationApply(root);
  return MIGRATION_SETS.flatMap((set) => lintSet(set, migrationFiles(root, set), apply));
}

if (isMain(import.meta.url)) report('migration-lint', lintRepository(repoRoot()));
