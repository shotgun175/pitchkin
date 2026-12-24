// What the routes of the owner may read. The owner runs the servers, but in the app sees no group: so
// each owner route names in ownerReads the columns that it reads, and this check reads the SQL of its
// handler, and of everything the handler uses, to see that it keeps to them. Some tables and columns no
// owner route may read, whatever it names. What a statement writes is not looked at, only what it reads
// to do so: an owner's action is written to the history of the person whom it is about.
//
// The SQL is read by SQLite itself, with the real schema, so "*", joins and subqueries hide nothing.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { constants, DatabaseSync } from 'node:sqlite';
import ts from 'typescript';
import { isMain, report } from './lib/cli.mjs';
import { repoRoot } from './lib/git.mjs';
import { isStatementText } from './lib/no-joined-sql.mjs';
import { migrationFiles, splitStatements } from './lib/sql.mjs';
import { MIGRATION_SETS } from './migration-lint.mjs';

/** Where the routes are declared. */
const ROUTES = 'apps/worker/src/routes.ts';

/** The tables that no owner route reads. */
const NEVER_TABLES = new Set([
  'account_events',
  'auth_links',
  'blobs',
  'blocks',
  'contact_seats',
  'contacts',
  'counters',
  'entities',
  'files',
  'ops',
  'passkeys',
  'recovery_codes',
]);

/** The columns that no owner route reads, of tables that it may read otherwise. */
const NEVER_COLUMNS = new Set([
  ...['devices.secret_hash', 'devices.old_secret_hash', 'devices.challenge_hash'],
  ...['devices.push_endpoint', 'devices.push_p256dh', 'devices.push_auth'],
  ...['devices.push_failures', 'devices.push_failed_at'],
  ...['groups.name', 'groups.link_secret', 'groups.balances'],
  ...['invites.secret_hash', 'invites.group_id', 'invites.seat_id'],
  ...['jobs.payload', 'jobs.group_id', 'jobs.ref_id'],
  ...['seats.name', 'seats.household'],
]);

/** What a statement that only counts the rows of a table reads of it. */
const COUNT = 'count';

/** Reads the SQL statements with the real schema. */
export class SqlReader {
  /** @param {string[]} migrations The texts of the migrations, oldest first. */
  constructor(migrations) {
    this.db = new DatabaseSync(':memory:');
    if (typeof this.db.setAuthorizer !== 'function')
      throw new Error('this check needs Node 24.10 or newer, as .nvmrc says');
    for (const text of migrations) this.db.exec(text);
    /** @type {Set<string>} */
    this.tables = new Set(
      this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map(({ name }) => String(name)),
    );
  }

  /**
   * Says whether a pair names a column of the schema, or the count of a table's rows.
   *
   * @param {string} pair A pair as table.column.
   * @returns {boolean} True when there is one.
   */
  knows(pair) {
    const [table = '', column = ''] = pair.split('.');
    if (!this.tables.has(table)) return false;
    if (column === COUNT) return true;
    return (
      this.db.prepare('SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2').get(table, column) !==
      undefined
    );
  }

  /**
   * Lists what a statement reads.
   *
   * @param {string} sql The statement.
   * @returns {string[]} Each column as table.column, and table.count where it only counts rows.
   * @throws {Error} When SQLite cannot read it.
   */
  readsOf(sql) {
    if (splitStatements(sql).length !== 1) throw new Error('not one statement');
    /** @type {Map<string, Set<string>>} */
    const reads = new Map();
    this.db.setAuthorizer((action, table, column) => {
      if (action === constants.SQLITE_READ && table !== null && this.tables.has(table))
        reads.set(table, (reads.get(table) ?? new Set()).add(column ?? ''));
      return constants.SQLITE_OK;
    });
    try {
      this.db.prepare(sql);
    } finally {
      this.db.setAuthorizer(null);
    }
    return [...reads].flatMap(([table, columns]) => {
      const named = [...columns].filter((column) => column !== '');
      return (named.length > 0 ? named : [COUNT]).map((column) => `${table}.${column}`);
    });
  }
}

/**
 * @typedef {object} OwnerRoute
 * @property {string} name Its method and path.
 * @property {string[]} reads What ownerReads names.
 * @property {ts.ObjectLiteralElementLike} handler The property that holds its handler.
 */

/**
 * Finds the property of an object.
 *
 * @param {ts.ObjectLiteralExpression} object The object.
 * @param {string} name The property's name.
 * @returns {ts.ObjectLiteralElementLike | undefined} The property.
 */
function propertyOf(object, name) {
  return object.properties.find(
    (each) => each.name !== undefined && ts.isIdentifier(each.name) && each.name.text === name,
  );
}

/**
 * Gives the text of a property that is a plain text.
 *
 * @param {ts.ObjectLiteralExpression} object The object.
 * @param {string} name The property's name.
 * @returns {string | null} The text; null when it is anything else.
 */
function textOf(object, name) {
  const property = propertyOf(object, name);
  return property !== undefined &&
    ts.isPropertyAssignment(property) &&
    ts.isStringLiteralLike(property.initializer)
    ? property.initializer.text
    : null;
}

/**
 * Finds the owner's routes in the file that declares all routes. A route that the check cannot read is
 * a problem, because it could be the owner's.
 *
 * @param {ts.SourceFile} file The file.
 * @returns {{ routes: OwnerRoute[], problems: string[] }} The routes, and what cannot be read.
 */
export function ownerRoutes(file) {
  /** @type {OwnerRoute[]} */
  const routes = [];
  /** @type {string[]} */
  const problems = [];
  /** @param {ts.Expression} node @returns {void} */
  const readRoute = (node) => {
    const at = `line ${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;
    const [object] = ts.isCallExpression(node) ? node.arguments : [];
    if (object === undefined || !ts.isObjectLiteralExpression(object)) {
      problems.push(`${at}: a route is not written out in the list, so it cannot be checked`);
      return;
    }
    const auth = textOf(object, 'auth');
    const name = `${textOf(object, 'method')} ${textOf(object, 'path')}`;
    if (auth === null || object.properties.some(ts.isSpreadAssignment)) {
      problems.push(`${at}: the level of a route is not written out, so it cannot be checked`);
      return;
    }
    if (auth !== 'owner') return;
    const given = propertyOf(object, 'ownerReads');
    const list = given !== undefined && ts.isPropertyAssignment(given) ? given.initializer : null;
    const handler = propertyOf(object, 'handler');
    if (
      list === null ||
      !ts.isArrayLiteralExpression(list) ||
      !list.elements.every(ts.isStringLiteralLike) ||
      handler === undefined
    ) {
      problems.push(`${name}: ownerReads is not a list of plain texts`);
      return;
    }
    const reads = list.elements.map((each) => /** @type {ts.StringLiteralLike} */ (each).text);
    routes.push({ name, reads, handler });
  };
  let found = false;
  /** @param {ts.Node} node @returns {void} */
  const look = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'ROUTES') {
      const value = node.initializer;
      if (value !== undefined && ts.isArrayLiteralExpression(value)) {
        found = true;
        value.elements.forEach(readRoute);
      }
    }
    ts.forEachChild(node, look);
  };
  look(file);
  if (!found) problems.push('there is no list named ROUTES');
  return { routes, problems };
}

/**
 * Lists every SQL statement that code uses: those written in it, and in every function and constant of
 * this repository that it names. Code that uses a whole list of statements uses all of them.
 *
 * @param {ts.TypeChecker} checker The types of the program.
 * @param {ts.Node} start The code.
 * @returns {string[]} The statements, each once.
 * @throws {Error} When an import cannot be followed: what is behind it would go unseen.
 */
export function statementsOf(checker, start) {
  /** @type {Set<ts.Node>} */
  const seen = new Set();
  /** @type {Set<string>} */
  const statements = new Set();

  /**
   * Gives the code behind a name.
   *
   * @param {ts.Node} name The name.
   * @returns {ts.Node[]} The functions and values; nothing for a type or a package's own code.
   */
  const behind = (name) => {
    let symbol = ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
    if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
      symbol = checker.getAliasedSymbol(symbol);
      if (symbol.declarations === undefined)
        throw new Error(`the import of ${name.getText()} leads nowhere`);
    }
    return (symbol?.declarations ?? []).filter((each) => {
      const file = each.getSourceFile();
      return (
        !file.isDeclarationFile &&
        !/[\\/]node_modules[\\/]/.test(file.fileName) &&
        !ts.isInterfaceDeclaration(each) &&
        !ts.isTypeAliasDeclaration(each) &&
        !ts.isPropertySignature(each) &&
        !ts.isMethodSignature(each) &&
        !ts.isParameter(each)
      );
    });
  };

  /** @param {ts.Node} node @returns {void} */
  const visit = (node) => {
    if (seen.has(node) || ts.isTypeNode(node)) return;
    seen.add(node);
    if (ts.isStringLiteralLike(node) && isStatementText(node.text)) statements.add(node.text);
    if (ts.isPropertyAccessExpression(node)) {
      const own = behind(node.name);
      if (own.length > 0) {
        own.forEach(visit);
        // Of an object that is only a list of values, the one that was asked for is all that is used.
        const lists = behind(node.expression).filter(ts.isVariableDeclaration);
        if (lists.length > 0 && own.every(ts.isPropertyAssignment)) return;
      }
      visit(node.expression);
      return;
    }
    if (ts.isIdentifier(node)) behind(node).forEach(visit);
    ts.forEachChild(node, visit);
  };
  visit(start);
  return [...statements];
}

/**
 * Says what is wrong with a route's reads.
 *
 * @param {OwnerRoute} route The route.
 * @param {string[]} statements The statements that its handler uses.
 * @param {SqlReader} reader Reads the statements.
 * @returns {string[]} Problems.
 */
function problemsOf({ name, reads }, statements, reader) {
  /** @param {string} pair @returns {boolean} */
  const never = (pair) => NEVER_TABLES.has(pair.split('.')[0] ?? '') || NEVER_COLUMNS.has(pair);
  const problems = reads.flatMap((pair) =>
    never(pair)
      ? [`${name}: ownerReads names ${pair}, which no owner route may read`]
      : reader.knows(pair)
        ? []
        : [`${name}: ownerReads names ${pair}, which is not in the schema`],
  );
  for (const sql of statements) {
    const shown = sql.replace(/\s+/g, ' ').trim().slice(0, 80);
    /** @type {string[]} */
    let pairs;
    try {
      pairs = reader.readsOf(sql);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      problems.push(`${name}: a statement cannot be read (${why}): ${shown}`);
      continue;
    }
    for (const pair of pairs) {
      if (never(pair)) problems.push(`${name}: reads ${pair}, which no owner route may: ${shown}`);
      else if (!reads.includes(pair))
        problems.push(`${name}: reads ${pair}, which ownerReads does not name: ${shown}`);
    }
  }
  return problems;
}

/**
 * Checks every owner route of a repository.
 *
 * @param {string} root The repository root, for the schema.
 * @param {string} [routesFile] The file that declares the routes.
 * @returns {{ routes: number, problems: string[] }} How many owner routes there are, and what is wrong.
 */
export function checkOwnerSql(root, routesFile = join(root, ROUTES)) {
  if (!existsSync(routesFile))
    return { routes: 0, problems: [`${relative(root, routesFile)} is missing`] };
  const text = readFileSync(routesFile, 'utf8');
  const plain = ts.createSourceFile(routesFile, text, ts.ScriptTarget.ES2022, true);
  const first = ownerRoutes(plain);
  if (first.routes.length === 0) return { routes: 0, problems: first.problems };

  const config = join(root, 'apps', 'worker', 'tsconfig.json');
  const { options, fileNames } = ts.parseJsonConfigFileContent(
    ts.readConfigFile(config, ts.sys.readFile).config,
    ts.sys,
    dirname(config),
  );
  const program = ts.createProgram(
    [routesFile, ...fileNames.filter((file) => file.endsWith('.d.ts'))],
    { ...options, noEmit: true, composite: false, emitDeclarationOnly: false },
  );
  const file = program.getSourceFile(routesFile);
  if (file === undefined) throw new Error('the routes cannot be read');
  const { routes, problems } = ownerRoutes(file);
  const checker = program.getTypeChecker();
  const reader = new SqlReader(
    MIGRATION_SETS.flatMap((set) => migrationFiles(root, set).map(({ text: sql }) => sql)),
  );
  return {
    routes: routes.length,
    problems: [
      ...problems,
      ...routes.flatMap((route) => problemsOf(route, statementsOf(checker, route.handler), reader)),
    ],
  };
}

if (isMain(import.meta.url)) {
  const { routes, problems } = checkOwnerSql(repoRoot());
  report('owner-sql', problems, ` (${routes} owner route${routes === 1 ? '' : 's'})`);
}
