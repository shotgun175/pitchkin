// The migration lint (spec 10.10, 12.4, S5): every migration of every set, read as text.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { repoRoot } from './lib/git.mjs';
import { classify, MIGRATION_NAME, migrationFiles, splitStatements } from './lib/sql.mjs';

/** Tables whose rows are many: indexing them, or updating or deleting without WHERE, costs a day's writes (S5). */
export const HOT_TABLES = ['ops', 'entities', 'files', 'blobs', 'seats', 'devices'];

/** The migration sets; receipts has no folder until plan 1d writes its migration. */
export const MIGRATION_SETS = ['ledger', 'receipts'];

/** A dated plan that checks the day's write headroom (S5), written as a comment in the migration. */
const WRITE_PLAN = /^--\s*write-plan:\s*\d{4}-\d{2}-\d{2}\s+\S/m;

/** The last statement of every migration: it records the file's own number (spec 7.1). */
const SCHEMA_VERSION =
  /^INSERT INTO meta \(key, value\) VALUES \('schema_version', '(\d+)'\) ON CONFLICT \(key\) DO UPDATE SET value = excluded\.value$/i;

/**
 * Lints one migration file.
 *
 * @param {string} set The migration set, such as ledger.
 * @param {string} name The file name.
 * @param {string} text The file's text.
 * @param {'unverified' | 'atomic' | 'partial'} apply What smoke item 14 found about D1 applying a file.
 * @returns {string[]} Problems, each starting with set/name.
 */
export function lintFile(set, name, text, apply) {
  const where = `${set}/${name}`;
  /** @type {string[]} */
  const problems = [];
  const number = MIGRATION_NAME.exec(name)?.[1];
  if (number === undefined)
    problems.push(`${where}: name it NNNN_words.sql with four digits and lower-case words`);
  const contract = name.endsWith('_contract.sql');
  const planned = WRITE_PLAN.test(text);
  const statements = splitStatements(text).map(classify);
  const created = new Set(statements.filter((s) => s.kind === 'create_table').map((s) => s.table));
  for (const statement of statements) {
    const first = statement.shape.split(' ').slice(0, 4).join(' ');
    if (/\bDROP\b/.test(statement.shape) && !contract) {
      problems.push(
        `${where}: "${first}" drops something; only a *_contract.sql file of a later release may (spec 10.10)`,
      );
    }
    if (/\bRENAME\b/.test(statement.shape) && !contract) {
      problems.push(
        `${where}: "${first}" renames something; only a *_contract.sql file may (spec 10.10)`,
      );
    }
    const notNull = /\bNOT NULL\b/.test(statement.shape) && !/\bDEFAULT\b/.test(statement.shape);
    if (statement.kind === 'add_column' && notNull && !contract) {
      problems.push(
        `${where}: a NOT NULL column needs a DEFAULT; new columns are nullable or defaulted (spec 10.10)`,
      );
    }
    const hot = statement.table !== null && HOT_TABLES.includes(statement.table);
    const indexesOldTable =
      statement.kind === 'create_index' && hot && !created.has(statement.table);
    const unbounded =
      (statement.kind === 'update' || statement.kind === 'delete') &&
      hot &&
      !/\bWHERE\b/.test(statement.shape);
    if ((indexesOldTable || unbounded) && !planned) {
      problems.push(
        `${where}: "${first}" writes a row per ${statement.table} row; add "-- write-plan: YYYY-MM-DD <how the day's write headroom was checked>" or run it as a bulk job (S5)`,
      );
    }
    if (statement.kind === 'transaction') {
      problems.push(
        `${where}: "${first}" controls a transaction; D1 runs each migration itself (spec 10.10)`,
      );
    }
    if (statement.kind === 'trigger')
      problems.push(`${where}: triggers are not used; the Worker enforces the rules (spec 7.1)`);
    if (apply !== 'atomic' && !statement.guarded) {
      problems.push(
        `${where}: "${first}" is not safe to run twice; until smoke item 14 shows D1 applies a file all or nothing, use IF NOT EXISTS or an upsert (spec 10.10)`,
      );
    }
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
  files.forEach((file, index) => {
    problems.push(...lintFile(set, file.name, file.text, apply));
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
