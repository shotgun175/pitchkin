// Reads migration SQL as text for the migration lint and the schema checks (spec 10.10, 12.4).
// Nothing here runs SQL.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Migration file names: four digits, an underscore, lower-case words (spec 7.1). */
export const MIGRATION_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

/**
 * Splits SQL text into statements: comments dropped, quoted text kept whole.
 *
 * @param {string} text The file's text.
 * @returns {string[]} Each statement without its semicolon, trimmed, in file order.
 */
export function splitStatements(text) {
  /** @type {string[]} */
  const statements = [];
  let current = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '-' && next === '-') {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
      current += ' ';
    } else if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      current += ' ';
    } else if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < text.length && !(text[j] === ch && text[j + 1] !== ch))
        j += text[j] === ch ? 2 : 1;
      current += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === ';') {
      if (current.trim() !== '') statements.push(current.trim());
      current = '';
      i += 1;
    } else {
      current += ch;
      i += 1;
    }
  }
  if (current.trim() !== '') statements.push(current.trim());
  return statements;
}

/**
 * Reduces a statement to its shape: string literals become '?', whitespace collapses, upper case.
 *
 * @param {string} statement One statement from splitStatements.
 * @returns {string} The shape, for keyword tests that must not see quoted text.
 */
export function shapeOf(statement) {
  return statement
    .replace(/'(?:[^']|'')*'/g, "'?'")
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * @typedef {object} StatementInfo
 * @property {string} text The statement as written.
 * @property {string} shape Its shape (shapeOf).
 * @property {'create_table' | 'create_index' | 'add_column' | 'insert' | 'update' | 'delete' | 'transaction' | 'trigger' | 'other'} kind
 * @property {string | null} table The table it creates, changes or indexes, in lower case.
 * @property {boolean} guarded True when running it twice leaves the same result (IF NOT EXISTS, an upsert or OR IGNORE).
 */

/**
 * Classifies one statement.
 *
 * @param {string} text One statement from splitStatements.
 * @returns {StatementInfo} What it does.
 */
export function classify(text) {
  const shape = shapeOf(text);
  /** @param {RegExpExecArray | null} match @param {number} at @returns {string | null} */
  const name = (match, at) => (match?.[at] ?? '').replace(/["`]/g, '').toLowerCase() || null;
  let match = /^CREATE TABLE (IF NOT EXISTS )?([\w"`]+)/.exec(shape);
  if (match)
    return {
      text,
      shape,
      kind: 'create_table',
      table: name(match, 2),
      guarded: match[1] !== undefined,
    };
  match = /^CREATE (UNIQUE )?INDEX (IF NOT EXISTS )?[\w"`]+ ON ([\w"`]+)/.exec(shape);
  if (match)
    return {
      text,
      shape,
      kind: 'create_index',
      table: name(match, 3),
      guarded: match[2] !== undefined,
    };
  match = /^ALTER TABLE ([\w"`]+) ADD /.exec(shape);
  if (match && !/ (DROP|RENAME) /.test(shape))
    return { text, shape, kind: 'add_column', table: name(match, 1), guarded: false };
  match = /^INSERT (OR (IGNORE|REPLACE) )?INTO ([\w"`]+)/.exec(shape);
  if (match) {
    const guarded = match[1] !== undefined || / ON CONFLICT /.test(shape);
    return { text, shape, kind: 'insert', table: name(match, 3), guarded };
  }
  match = /^UPDATE (OR \w+ )?([\w"`]+) /.exec(shape);
  if (match) return { text, shape, kind: 'update', table: name(match, 2), guarded: false };
  match = /^DELETE FROM ([\w"`]+)/.exec(shape);
  if (match) return { text, shape, kind: 'delete', table: name(match, 1), guarded: false };
  if (/^(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/.test(shape)) {
    return { text, shape, kind: 'transaction', table: null, guarded: false };
  }
  if (/^CREATE (TEMP |TEMPORARY )?TRIGGER\b/.test(shape))
    return { text, shape, kind: 'trigger', table: null, guarded: false };
  return { text, shape, kind: 'other', table: null, guarded: false };
}

/**
 * @typedef {object} MigrationFile
 * @property {string} name The file name, such as 0001_ledger.sql.
 * @property {string} path The path relative to the repository root, with forward slashes.
 * @property {string} text The file's text.
 */

/**
 * Lists one migration set's .sql files in name order; a missing folder means no migrations yet
 * (the receipts set arrives with plan 1d).
 *
 * @param {string} root The repository root.
 * @param {string} set The set's folder under packages/db/migrations, such as ledger.
 * @returns {MigrationFile[]} The files.
 */
export function migrationFiles(root, set) {
  const folder = join(root, 'packages', 'db', 'migrations', set);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => ({
      name,
      path: `packages/db/migrations/${set}/${name}`,
      text: readFileSync(join(folder, name), 'utf8'),
    }));
}
