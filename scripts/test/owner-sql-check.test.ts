import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownRoot } from '../lib/git.mjs';
import { checkOwnerSql, SqlReader } from '../owner-sql-check.mjs';

const ROOT = ownRoot();
/** A module of the repository, as a file elsewhere imports it. */
const from = (path: string): string => JSON.stringify(join(ROOT, path).replaceAll('\\', '/'));

let folder = '';
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'pitchkin owner '))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** The problems of one owner route, whose handler and reads a test gives, and of what stands beside it. */
function problemsWith(handler: string, reads: readonly string[], beside = ''): string[] {
  const file = join(folder, 'routes.ts');
  writeFileSync(
    file,
    `import { HOT_STATEMENTS } from ${from('packages/db/src/index')};
import { defineRoute } from ${from('apps/worker/src/route')};
import { health } from ${from('apps/worker/src/handlers/health')};
type Ctx = { db: { all(sql: string): unknown } };
${beside}
export const used = [HOT_STATEMENTS, health];
export const ROUTES = [
  defineRoute({ method: 'GET', path: '/api/plain', auth: 'none', handler: (c: Ctx) => c.db.all('SELECT * FROM ops') }),
  defineRoute({
    method: 'GET',
    path: '/api/owner/x',
    auth: 'owner',
    ownerReads: ${JSON.stringify(reads)},
    handler: ${handler},
  }),
];
`,
  );
  const { routes, problems } = checkOwnerSql(ROOT, file);
  expect(routes).toBe(1);
  return problems.map((problem) => problem.replace('GET /api/owner/x: ', ''));
}
/** A handler that runs one statement. */
const runs = (sql: string): string => `(c: Ctx) => c.db.all(${JSON.stringify(sql)})`;

describe('owner-sql-check', () => {
  it('passes the routes of the repository', () => {
    expect(checkOwnerSql(ROOT).problems).toEqual([]);
  });

  it('allows a read of the columns that the route names, and any write', () => {
    expect(
      problemsWith(runs('SELECT id FROM accounts WHERE role = ?1 ORDER BY created_at'), [
        'accounts.id',
        'accounts.role',
        'accounts.created_at',
      ]),
    ).toEqual([]);
    const event =
      "INSERT INTO account_events (account_id, seq, kind, created_at) SELECT id, 1, 'x', 2 FROM accounts";
    expect(problemsWith(runs(event), ['accounts.id'])).toEqual([]);
    expect(problemsWith('() => null', ['accounts.id'])).toEqual([]);
  });

  it('finds a column that the route does not name, wherever it stands in the statement', () => {
    const statements = [
      'SELECT id, email FROM accounts',
      'SELECT id FROM accounts WHERE email = ?1',
      'SELECT id FROM accounts ORDER BY email',
      'SELECT id FROM (SELECT id, email FROM accounts)',
      'WITH a AS (SELECT * FROM (SELECT id, email FROM accounts)) SELECT id FROM a',
      "UPDATE accounts SET status = 'x' WHERE id = ?1 RETURNING email",
    ];
    const handler = `(c: Ctx) => ${JSON.stringify(statements)}.map((sql) => c.db.all(sql))`;
    expect(problemsWith(handler, ['accounts.id'])).toEqual(
      statements.map(
        (sql) => `reads accounts.email, which ownerReads does not name: ${sql.slice(0, 80)}`,
      ),
    );
  });

  it('finds a join to a table that no owner route may read', () => {
    const sql = 'SELECT g.id FROM groups g JOIN ops o ON o.group_id = g.id';
    const why = `reads ops.group_id, which no owner route may: ${sql}`;
    expect(problemsWith(runs(sql), ['groups.id'])).toEqual([why]);
    // Naming it does not help.
    expect(problemsWith(runs(sql), ['groups.id', 'ops.group_id'])).toEqual([
      'ownerReads names ops.group_id, which no owner route may read',
      why,
    ]);
  });

  it('finds the name of a group and the address of a phone, though their tables may be read', () => {
    const sql = 'SELECT g.name, d.push_endpoint FROM groups g, devices d';
    expect(problemsWith(runs(sql), ['groups.name'])).toEqual([
      'ownerReads names groups.name, which no owner route may read',
      `reads groups.name, which no owner route may: ${sql}`,
      `reads devices.push_endpoint, which no owner route may: ${sql}`,
    ]);
  });

  it('counts every column of SELECT *', () => {
    const problems = problemsWith(runs('SELECT * FROM jobs'), ['jobs.kind', 'jobs.due_at']);
    expect(problems).toHaveLength(9);
    expect(problems).toContain('reads jobs.payload, which no owner route may: SELECT * FROM jobs');
    expect(problems).toContain(
      'reads jobs.attempts, which ownerReads does not name: SELECT * FROM jobs',
    );
  });

  it('wants a count of rows named too', () => {
    const sql = 'SELECT count(*) FROM seats';
    expect(problemsWith(runs(sql), [])).toEqual([
      `reads seats.count, which ownerReads does not name: ${sql}`,
    ]);
    expect(problemsWith(runs(sql), ['seats.count'])).toEqual([]);
    expect(problemsWith(runs('SELECT count(*) FROM ops'), [])).toHaveLength(1);
  });

  it('follows the handler to a statement of the shared list, and to that one alone', () => {
    const named = '(c: Ctx) => c.db.all(HOT_STATEMENTS.metaRead)';
    expect(problemsWith(named, ['meta.key', 'meta.value'])).toEqual([]);
    expect(problemsWith('health', ['meta.key', 'meta.value'])).toEqual([]);
    expect(problemsWith('health', ['meta.key'])).toEqual([
      expect.stringMatching(/^reads meta\.value, which ownerReads does not name/),
    ]);
  });

  it('follows it through functions, constants and shorthand', () => {
    const beside = `const SQL = 'SELECT email FROM accounts';
const parts = { SQL };
const inner = (c: Ctx) => c.db.all(parts.SQL);
function handler(c: Ctx) { return inner(c); }`;
    const why = 'reads accounts.email, which ownerReads does not name: SELECT email FROM accounts';
    expect(problemsWith('handler', [], beside)).toEqual([why]);
  });

  it('takes all statements of a list that is used as a whole', () => {
    const problems = problemsWith("(c: Ctx) => c.db.all(HOT_STATEMENTS['meta' + 'Read'])", []);
    expect(problems.length).toBeGreaterThan(100);
  });

  it('refuses what it cannot read', () => {
    expect(problemsWith(runs('SELECT nope FROM accounts'), [])).toEqual([
      'a statement cannot be read (no such column: nope): SELECT nope FROM accounts',
    ]);
    expect(problemsWith(runs('SELECT id FROM accounts; SELECT 1'), ['accounts.id'])).toEqual([
      'a statement cannot be read (not one statement): SELECT id FROM accounts; SELECT 1',
    ]);
    expect(problemsWith('() => null', ['accounts.nope', 'nope.id'])).toEqual([
      'ownerReads names accounts.nope, which is not in the schema',
      'ownerReads names nope.id, which is not in the schema',
    ]);
    expect(() => problemsWith('gone', [], "import { gone } from './gone';")).toThrow(
      'the import of gone leads nowhere',
    );
  });

  it('refuses a route whose level it cannot see', () => {
    const file = join(folder, 'routes.ts');
    const problemsIn = (text: string): string[] => {
      writeFileSync(file, text);
      return checkOwnerSql(ROOT, file).problems;
    };
    expect(problemsIn('export const ROUTES = [other];')).toEqual([
      'line 1: a route is not written out in the list, so it cannot be checked',
    ]);
    const hidden = 'line 1: the level of a route is not written out, so it cannot be checked';
    expect(problemsIn('const ROUTES = [defineRoute({ auth: LEVEL })];')).toEqual([hidden]);
    expect(problemsIn("const ROUTES = [defineRoute({ auth: 'none', ...more })];")).toEqual([
      hidden,
    ]);
    const owner = "method: 'GET', path: '/api/x', auth: 'owner', handler: h";
    for (const reads of ['', ', ownerReads: READS', ', ownerReads: [READ]'])
      expect(problemsIn(`const ROUTES = [defineRoute({ ${owner}${reads} })];`)).toEqual([
        'GET /api/x: ownerReads is not a list of plain texts',
      ]);
    expect(problemsIn('export const OTHER = [];')).toEqual(['there is no list named ROUTES']);
    rmSync(file);
    expect(checkOwnerSql(ROOT, file).problems).toEqual([expect.stringMatching(/is missing$/)]);
  });
});

describe('SqlReader', () => {
  it('leaves out lists and names that a statement makes itself', () => {
    const reader = new SqlReader(['CREATE TABLE a (id TEXT, n TEXT)']);
    expect(
      reader.readsOf('WITH x AS (SELECT value AS id FROM json_each(?1)) SELECT a.id FROM a JOIN x'),
    ).toEqual(['a.id']);
  });
});
