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
    } else if (ch === '[') {
      const end = text.indexOf(']', i);
      const close = end === -1 ? text.length : end + 1;
      current += text.slice(i, close);
      i = close;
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
 * @typedef {object} Token
 * @property {'word' | 'quoted' | 'string' | 'other'} kind A bare word, a quoted name, a string, or anything else.
 * @property {string} text The token as written.
 * @property {string} word A bare word in upper case; empty for every other token, so a quoted name is never a keyword.
 * @property {string | null} name The name it spells, unquoted and in lower case. SQLite takes a string as a name too.
 * @property {number} depth How many parentheses it stands in; a parenthesis itself counts as outside.
 */

/** One token: a blob, a string, a quoted name, a bare word, a number or a single symbol. */
const TOKEN =
  /([xX]'[^']*')|('(?:[^']|'')*')|("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])|([A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*)|(\.?\d[\w.]*)|([^ \t\n\f\r])/g;

/**
 * Splits a statement into tokens.
 *
 * @param {string} statement One statement from splitStatements.
 * @returns {Token[]} The tokens; none when a quote or a parenthesis is not closed.
 */
function tokensOf(statement) {
  /** @type {Token[]} */
  const tokens = [];
  let depth = 0;
  for (const [text, , string, quoted, word, , symbol] of statement.matchAll(TOKEN)) {
    if (symbol !== undefined && /["'`[\]]/.test(symbol)) return [];
    if (symbol === ')') depth -= 1;
    if (depth < 0) return [];
    const inner = (string ?? quoted ?? '').slice(1, -1).replace(/(['"`])\1/g, '$1');
    const kind =
      word !== undefined
        ? 'word'
        : quoted !== undefined
          ? 'quoted'
          : string !== undefined
            ? 'string'
            : 'other';
    tokens.push({
      kind,
      text,
      word: (word ?? '').toUpperCase(),
      name: kind === 'other' ? null : (word ?? inner).toLowerCase(),
      depth,
    });
    if (symbol === '(') depth += 1;
  }
  return depth === 0 ? tokens : [];
}

/**
 * Says whether the tokens at a place are these keywords.
 *
 * @param {Token[]} tokens A statement's tokens.
 * @param {number} at The place of the first keyword.
 * @param {string[]} words Upper-case keywords.
 * @returns {boolean} True when they all match.
 */
function has(tokens, at, ...words) {
  return words.every((word, offset) => tokens[at + offset]?.word === word);
}

/**
 * Finds a keyword outside every parenthesis.
 *
 * @param {Token[]} tokens A statement's tokens.
 * @param {number} from Where to start.
 * @param {string[]} words Any of these upper-case keywords.
 * @returns {number} Its place, or the number of tokens when there is none.
 */
function find(tokens, from, ...words) {
  const at = tokens.findIndex(
    (token, i) => i >= from && token.depth === 0 && words.includes(token.word),
  );
  return at === -1 ? tokens.length : at;
}

/**
 * Reads a name that may be quoted and may start with "main.", the only schema a migration uses.
 *
 * @param {Token[]} tokens A statement's tokens.
 * @param {number} at Where the name starts.
 * @returns {{ name: string, next: number } | null} The name and the place after it, or null.
 */
function readName(tokens, at) {
  const name = tokens[at]?.name ?? null;
  if (name === null) return null;
  if (tokens[at + 1]?.text !== '.') return { name, next: at + 1 };
  const second = tokens[at + 2]?.name ?? null;
  return name === 'main' && second !== null ? { name: second, next: at + 3 } : null;
}

/**
 * @typedef {object} NewColumn
 * @property {boolean} notNull True when it is NOT NULL.
 * @property {'none' | 'null' | 'value' | 'expression'} fallback Its DEFAULT: missing, NULL, a plain value, or anything SQLite works out.
 * @property {boolean} references True when it has a REFERENCES clause.
 * @property {string | null} unread The first word the lint does not know in a new column, or null.
 */

/** Keywords that end a column's type and start its constraints. */
const COLUMN_WORDS =
  'CONSTRAINT NULL NOT DEFAULT COLLATE REFERENCES CHECK UNIQUE PRIMARY GENERATED AS'.split(' ');

/**
 * Reads the definition of a column that ALTER TABLE adds.
 *
 * @param {Token[]} tokens The statement's tokens.
 * @param {number} at The place after the column's name.
 * @returns {NewColumn} What the lint needs to know.
 */
function readNewColumn(tokens, at) {
  /** @type {NewColumn} */
  const column = { notNull: false, fallback: 'none', references: false, unread: null };
  let i = at;
  /** Steps over one group in parentheses, if there is one here. */
  const skipGroup = () => {
    if (tokens[i]?.text !== '(') return;
    const open = i;
    i = tokens.findIndex((token, k) => k > open && token.text === ')' && token.depth === 0) + 1;
  };
  while (tokens[i]?.kind === 'word' && !COLUMN_WORDS.includes(tokens[i]?.word ?? '')) i += 1;
  skipGroup();
  while (i < tokens.length) {
    if (has(tokens, i, 'NULL')) {
      i += 1;
    } else if (has(tokens, i, 'NOT', 'NULL')) {
      column.notNull = true;
      i += 2;
    } else if (has(tokens, i, 'COLLATE')) {
      i += 2;
    } else if (has(tokens, i, 'DEFAULT')) {
      i += /^[+-]$/.test(tokens[i + 1]?.text ?? '') ? 2 : 1;
      if (has(tokens, i, 'NULL')) column.fallback = 'null';
      else if (/^(true|false|\.?\d.*|x?'.*)$/is.test(tokens[i]?.text ?? ''))
        column.fallback = 'value';
      else return { ...column, fallback: 'expression' };
      i += 1;
    } else if (has(tokens, i, 'REFERENCES')) {
      column.references = true;
      i += 2;
      skipGroup();
      while (has(tokens, i, 'ON', 'DELETE') || has(tokens, i, 'ON', 'UPDATE'))
        i += has(tokens, i + 2, 'SET') || has(tokens, i + 2, 'NO') ? 4 : 3;
    } else {
      return { ...column, unread: tokens[i]?.text ?? '' };
    }
  }
  return column;
}

/**
 * Says whether an UPDATE names the one row it changes by the row's key: its whole WHERE clause is
 * key = 'a string', and no FROM clause joins another table.
 *
 * @param {Token[]} tokens The statement's tokens.
 * @param {number} from The place after the table's name.
 * @returns {boolean} True for one row of a table whose key column is called key, such as meta.
 */
function namesOneKey(tokens, from) {
  const where = find(tokens, from, 'WHERE');
  const [column, equals, value, ...rest] = tokens.slice(where + 1);
  return (
    find(tokens, from, 'FROM') === tokens.length &&
    column?.kind !== 'string' &&
    column?.name === 'key' &&
    equals?.text === '=' &&
    value?.kind === 'string' &&
    rest.length === 0
  );
}

/** Functions and keywords that can give another value on the next run. */
const CHANGING_FUNCTIONS =
  'random randomblob date time datetime julianday unixepoch strftime changes total_changes last_insert_rowid'.split(
    ' ',
  );
const CHANGING_WORDS = ['CURRENT_TIMESTAMP', 'CURRENT_DATE', 'CURRENT_TIME'];

/**
 * Says whether an INSERT leaves the same rows when it runs again: a conflict does nothing, or only
 * sets columns to the values the statement itself brings (x = excluded.x), and no value changes
 * from run to run. The caller checks what a query reads.
 *
 * @param {Token[]} tokens The statement's tokens.
 * @param {number} from The place after the table's name.
 * @param {boolean} ignores True for INSERT OR IGNORE.
 * @returns {boolean} True when it is safe to run twice.
 */
function insertsOnce(tokens, from, ignores) {
  const changing = tokens.some(
    (token, i) =>
      CHANGING_WORDS.includes(token.word) ||
      (CHANGING_FUNCTIONS.includes(token.name ?? '') && tokens[i + 1]?.text === '('),
  );
  if (changing) return false;
  const conflict = tokens.findIndex(
    (token, i) => i >= from && token.depth === 0 && has(tokens, i, 'ON', 'CONFLICT'),
  );
  if (conflict === -1) return ignores;
  const action = find(tokens, conflict, 'DO');
  if (has(tokens, action, 'DO', 'NOTHING')) return action + 2 === tokens.length;
  if (!has(tokens, action, 'DO', 'UPDATE', 'SET')) return false;
  for (let i = action + 3; ; i += 6) {
    const [column, equals, excluded, dot, value, comma] = tokens.slice(i, i + 6);
    const same =
      equals?.text === '=' &&
      excluded?.name === 'excluded' &&
      dot?.text === '.' &&
      value !== undefined &&
      value.name !== null &&
      value.name === column?.name;
    if (!same) return false;
    if (comma === undefined) return true;
    if (comma.text !== ',') return false;
  }
}

/**
 * @typedef {object} StatementInfo
 * @property {string} text The statement as written.
 * @property {string} shape Its shape (shapeOf).
 * @property {'create_table' | 'create_index' | 'add_column' | 'drop_table' | 'drop_index' | 'drop_column' | 'rename' | 'insert' | 'update' | 'delete' | 'transaction' | 'trigger' | 'other'} kind What it does; other is anything this file cannot read.
 * @property {string | null} table The table it creates, changes or indexes, in lower case.
 * @property {string | null} name The index or column it drops, or the new name it gives a table, in lower case.
 * @property {boolean} guarded True when running it twice leaves the same result (IF [NOT] EXISTS, or an insert that insertsOnce passes).
 * @property {boolean} unique True for a UNIQUE index.
 * @property {boolean} oneKey True for an UPDATE of the one row that key = 'a string' names (namesOneKey).
 * @property {boolean} copies True for an INSERT fed by a query.
 * @property {boolean} replaces True for REPLACE, INSERT OR REPLACE and UPDATE OR REPLACE, which delete the rows they conflict with.
 * @property {string[]} reads For an INSERT with a query, every name outside its target, tables and columns alike.
 * @property {NewColumn | null} column The column that ALTER TABLE adds.
 */

/**
 * Reads a CREATE TABLE statement as its parts, so that spacing and the order of columns and
 * constraints do not count when two are compared.
 *
 * @param {string} statement A CREATE TABLE statement.
 * @returns {{ entries: { name: string | null, text: string }[], options: string }} Each column and constraint with its first name, and what follows the closing parenthesis.
 */
export function tableParts(statement) {
  const tokens = tokensOf(statement);
  const open = tokens.findIndex((token) => token.text === '(');
  const close = tokens.findIndex((token) => token.text === ')' && token.depth === 0);
  /** @param {Token[]} list @returns {string} */
  const textOf = (list) => list.map((token) => token.text).join(' ');
  /** @type {Token[][]} */
  const entries = [[]];
  for (const token of tokens.slice(open + 1, close)) {
    if (token.text === ',' && token.depth === 1) entries.push([]);
    else entries.at(-1)?.push(token);
  }
  return {
    entries: entries.map((entry) => ({ name: entry[0]?.name ?? null, text: textOf(entry) })),
    options: textOf(tokens.slice(close + 1)),
  };
}

/**
 * Classifies one statement. Whatever it does not fully recognize is of kind other, which the lint
 * refuses.
 *
 * @param {string} text One statement from splitStatements.
 * @returns {StatementInfo} What it does.
 */
export function classify(text) {
  const tokens = tokensOf(text);
  /** @type {StatementInfo} */
  const other = {
    text,
    shape: shapeOf(text),
    kind: 'other',
    table: null,
    name: null,
    guarded: false,
    unique: false,
    oneKey: false,
    copies: false,
    replaces: false,
    reads: [],
    column: null,
  };
  const start = has(tokens, 0, 'WITH')
    ? find(tokens, 1, 'SELECT', 'VALUES', 'INSERT', 'REPLACE', 'UPDATE', 'DELETE')
    : 0;
  const verb = tokens[start]?.word ?? '';

  if (['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'].includes(verb))
    return { ...other, kind: 'transaction' };

  if (verb === 'CREATE') {
    const temporary = has(tokens, 1, 'TEMP') || has(tokens, 1, 'TEMPORARY');
    if (has(tokens, temporary ? 2 : 1, 'TRIGGER')) return { ...other, kind: 'trigger' };
    const unique = has(tokens, 1, 'UNIQUE', 'INDEX');
    const what = unique ? 2 : 1;
    const guarded = has(tokens, what + 1, 'IF', 'NOT', 'EXISTS');
    const made = readName(tokens, what + (guarded ? 4 : 1));
    if (made === null) return other;
    if (has(tokens, what, 'TABLE') && tokens[made.next]?.text === '(')
      return { ...other, kind: 'create_table', table: made.name, guarded };
    if (!has(tokens, what, 'INDEX') || !has(tokens, made.next, 'ON')) return other;
    const table = tokens[made.next + 1]?.name ?? null;
    return table === null ? other : { ...other, kind: 'create_index', table, guarded, unique };
  }

  if (verb === 'DROP') {
    const guarded = has(tokens, 2, 'IF', 'EXISTS');
    const name = readName(tokens, guarded ? 4 : 2)?.name ?? null;
    if (name !== null && has(tokens, 1, 'TABLE'))
      return { ...other, kind: 'drop_table', table: name, guarded };
    if (name !== null && has(tokens, 1, 'INDEX'))
      return { ...other, kind: 'drop_index', name, guarded };
    return other;
  }

  if (verb === 'ALTER' && has(tokens, 1, 'TABLE')) {
    const target = readName(tokens, 2);
    if (target === null) return other;
    const table = target.name;
    if (has(tokens, target.next, 'RENAME', 'TO')) {
      const name = tokens[target.next + 2]?.name ?? null;
      return name === null ? other : { ...other, kind: 'rename', table, name };
    }
    if (has(tokens, target.next, 'RENAME')) return { ...other, kind: 'rename', table };
    const at = target.next + (has(tokens, target.next + 1, 'COLUMN') ? 2 : 1);
    const name = tokens[at]?.name ?? null;
    if (name === null || has(tokens, at, 'CONSTRAINT') || has(tokens, at, 'CHECK')) return other;
    if (has(tokens, target.next, 'ADD'))
      return { ...other, kind: 'add_column', table, column: readNewColumn(tokens, at + 1) };
    if (has(tokens, target.next, 'DROP')) return { ...other, kind: 'drop_column', table, name };
    return other;
  }

  const action = has(tokens, start + 1, 'OR') ? (tokens[start + 2]?.word ?? '') : '';
  const after = start + (action === '' ? 1 : 3);
  const replaces = verb === 'REPLACE' || action === 'REPLACE';

  if (verb === 'UPDATE') {
    const target = readName(tokens, after);
    if (target === null) return other;
    const oneKey = namesOneKey(tokens, target.next);
    return { ...other, kind: 'update', table: target.name, oneKey, replaces };
  }

  if (verb === 'DELETE' && has(tokens, after, 'FROM')) {
    const target = readName(tokens, after + 1);
    return target === null ? other : { ...other, kind: 'delete', table: target.name };
  }

  if ((verb === 'INSERT' || verb === 'REPLACE') && has(tokens, after, 'INTO')) {
    const target = readName(tokens, after + 1);
    if (target === null) return other;
    const body = find(tokens, target.next, 'WITH', 'SELECT', 'VALUES', 'DEFAULT');
    const queries = tokens.some((token) => token.word === 'SELECT');
    const outside = [...tokens.slice(0, start), ...tokens.slice(body)];
    return {
      ...other,
      kind: 'insert',
      table: target.name,
      guarded: insertsOnce(tokens, target.next, action === 'IGNORE'),
      copies: find(tokens, target.next, 'SELECT') < tokens.length,
      replaces,
      reads: queries ? outside.flatMap((token) => token.name ?? []) : [],
    };
  }
  return other;
}

/**
 * @typedef {object} MigrationFile
 * @property {string} name The file name, such as 0001_ledger.sql.
 * @property {string} path The path relative to the repository root, with forward slashes.
 * @property {string} text The file's text.
 */

/**
 * Lists one migration set's .sql files in name order; a missing folder means no migrations yet
 * (the receipts set has no folder until receipt storage is built).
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
