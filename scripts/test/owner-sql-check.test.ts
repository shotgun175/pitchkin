import { describe, expect, it } from 'vitest';
import { ownRoot } from '../lib/git.mjs';
import { migrationFiles } from '../lib/sql.mjs';
import {
  checkOwnerSql,
  MAY_SHOW,
  SqlReader,
  statementProblems,
  wordProblems,
} from '../owner-sql-check.mjs';

const ROOT = ownRoot();
const reader = new SqlReader(migrationFiles(ROOT, 'ledger').map(({ text }) => text));

/** The problems of one statement that says what it shows. */
const problemsOf = (sql: string, ...shows: string[]): string[] =>
  statementProblems({ x: { sql, shows } }, reader).map((problem) => problem.replace('x: ', ''));

describe('the statements of the owner', () => {
  it('pass as they are, and so does the code of the Worker', async () => {
    expect(await checkOwnerSql(ROOT)).toEqual({ statements: 0, problems: [] });
  });

  it('may show the columns of the list and what is worked out from them', () => {
    expect(
      problemsOf(
        'SELECT id, display_name AS n FROM accounts WHERE role = ?1 ORDER BY created_at',
        'accounts.id',
        'accounts.display_name',
      ),
    ).toEqual([]);
    expect(
      problemsOf(
        'WITH a AS (SELECT * FROM (SELECT id, status FROM accounts)) SELECT id FROM a',
        'accounts.id',
      ),
    ).toEqual(['cannot be read: it takes all columns with *']);
    expect(
      problemsOf(
        'WITH d AS (SELECT day, value FROM usage_daily) SELECT day, max(value) AS most FROM d GROUP BY day',
        'usage_daily.day',
        'usage_daily.value',
      ),
    ).toEqual([]);
  });

  it('may count what it may not show', () => {
    const perGroup =
      "SELECT g.id, count(*) FROM groups g JOIN seats s ON s.group_id = g.id AND s.status = 'active' GROUP BY g.id";
    expect(problemsOf(perGroup, 'groups.id', 'seats.count')).toEqual([]);
    expect(problemsOf('SELECT count(*) FROM seats', 'seats.count')).toEqual([]);
    expect(
      problemsOf('SELECT kind, count(*) FROM jobs GROUP BY kind', 'jobs.kind', 'jobs.count'),
    ).toEqual([]);
    const grants = 'SELECT count(*) FROM guest_grants WHERE group_id = ?1 AND revoked_at IS NULL';
    expect(problemsOf(grants, 'guest_grants.count')).toEqual([]);
    expect(problemsOf(grants)).toEqual(['shows guest_grants.count, which it does not say']);
  });

  it('may show nothing else of the schema: each column of each table is tried', () => {
    const allowed = Object.entries(MAY_SHOW).flatMap(([table, columns]) =>
      columns.map((column) => `${table}.${column}`),
    );
    const every = [...reader.tables].flatMap(([table, columns]) =>
      columns.map((column) => [table, column] as const),
    );
    const shown = every.filter(([table, column]) => {
      const pair = `${table}.${column}`;
      return problemsOf(`SELECT ${column} FROM ${table}`, pair).length === 0;
    });
    expect(shown.map((pair) => pair.join('.')).sort()).toEqual([...allowed].sort());
    expect(every.length).toBeGreaterThan(allowed.length + 100);
    // What the owner's screens may show, as the privacy notice promises it. A longer list is a new
    // promise, never a repair of this test.
    expect(MAY_SHOW).toEqual({
      accounts: ['id', 'display_name', 'role', 'status', 'created_at', 'invited_by'],
      devices: ['kind', 'ops_day', 'ops_n'],
      groups: ['id', 'kind', 'created_at', 'last_activity_at', 'deleted_at', 'purge_after'],
      invites: ['id', 'created_by', 'created_at', 'expires_at', 'used_at', 'used_by', 'revoked_at'],
      jobs: ['kind'],
      receipt_slots: [...(reader.tables.get('receipt_slots') ?? [])],
      usage_daily: ['day', 'metric', 'value'],
    });
  });

  it('may count the rows of no other table, and read none on the way', () => {
    const counted = [...reader.tables.keys()].filter(
      (table) => problemsOf(`SELECT count(*) FROM ${table}`, `${table}.count`).length === 0,
    );
    expect(counted.sort()).toEqual([...Object.keys(MAY_SHOW), 'guest_grants', 'seats'].sort());
    const [first] = problemsOf('SELECT a.id FROM accounts a, ops', 'accounts.id');
    expect(first).toBe('reads ops.count, which no statement of the owner may');
  });

  it.each<[string, string, string, ...string[]]>([
    [
      'a column under another name',
      'SELECT email AS id FROM accounts',
      'shows accounts.email, which may be shown only masked',
      'accounts.email',
    ],
    [
      'a column in an expression',
      "SELECT 'x' || email AS mail FROM accounts",
      'shows accounts.email, which may be shown only masked',
    ],
    [
      'a column in a function',
      'SELECT max(name) FROM groups',
      'shows groups.name, which the owner may not see',
    ],
    [
      'a column in a filter',
      'SELECT id FROM groups WHERE name LIKE ?1',
      'reads groups.name, which no statement of the owner may',
      'groups.id',
    ],
    [
      'the group of a seat, though it may choose what is counted',
      'SELECT group_id, count(*) FROM seats GROUP BY group_id',
      'shows seats.group_id, which the owner may not see',
      'seats.count',
    ],
    [
      'the group of a seat in an expression',
      'SELECT max(group_id), count(*) FROM seats',
      'shows seats.group_id, which the owner may not see',
      'seats.count',
    ],
    [
      'a column behind a join',
      'SELECT g.id, o.state FROM groups g JOIN ops o ON o.group_id = g.id',
      'shows ops.state, which the owner may not see',
      'groups.id',
    ],
    [
      'what a change gives back',
      "UPDATE accounts SET status = 'x' WHERE id = ?1 RETURNING email",
      'shows accounts.email, which may be shown only masked',
    ],
    [
      'what a change copies from elsewhere',
      'INSERT INTO account_events (account_id, seq, kind, payload, created_at) SELECT id, 1, ?1, email, 2 FROM accounts',
      'reads accounts.email, which no statement of the owner may',
    ],
    ['a change of a group', 'DELETE FROM groups WHERE id = ?1', 'deletes rows of groups'],
    [
      'an account of its own making',
      'INSERT INTO accounts (id, display_name, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)',
      'adds rows to accounts',
    ],
    [
      'the group of a phone, kept where a later answer may show it',
      'UPDATE invites SET revoked_at = (SELECT group_id FROM guest_grants WHERE device_id = ?2) WHERE id = ?1',
      'changes rows by what guest_grants holds',
    ],
    [
      'the group of a name, taken from a joined table',
      'UPDATE accounts SET status = s.group_id FROM seats s WHERE s.status = ?1',
      'changes rows by what seats holds',
    ],
    [
      'the number of names, kept in the history of an account',
      'INSERT INTO account_events (account_id, seq, kind, payload, created_at) SELECT ?1, 1, ?2, (SELECT count(*) FROM seats), 2',
      'changes rows by what seats holds',
    ],
    [
      'the id of a phone, kept in a column that is shown',
      'UPDATE accounts SET status = (SELECT d.id FROM devices d WHERE d.account_id = accounts.id) WHERE id = ?1',
      'could keep devices.id where somebody sees it',
    ],
    [
      'the id of a phone, kept in the history of an account',
      "INSERT INTO account_events (account_id, seq, kind, payload, created_at) SELECT a.id, a.event_seq + 1, 'x', (SELECT d.id FROM devices d WHERE d.account_id = a.id), 1 FROM accounts a",
      'could keep devices.id where somebody sees it',
    ],
    [
      'the account of a phone, kept in the time of an invite',
      'UPDATE invites SET revoked_at = (SELECT account_id FROM devices WHERE id = ?2) WHERE id = ?1',
      'could keep devices.account_id where somebody sees it',
    ],
    [
      'the id of a phone, kept in a number that the phones of an account get',
      'UPDATE accounts SET rev = d.id FROM devices d WHERE d.account_id = accounts.id',
      'could keep devices.id where somebody sees it',
    ],
    [
      'less than it says',
      'SELECT id FROM accounts',
      'says jobs.kind, which it does not show',
      'accounts.id',
      'jobs.kind',
    ],
    [
      'the hidden key of a row',
      'SELECT rowid FROM jobs',
      'shows jobs.rowid, which the owner may not see',
    ],
  ])('refuses %s', (_, sql, problem, ...shows) => {
    expect(problemsOf(sql, ...shows)).toContain(problem);
  });

  it.each([
    ['SELECT * FROM jobs', 'it takes all columns with *'],
    ['SELECT id, j.* FROM jobs j', 'it takes all columns with *'],
    ['/* a */ SELECT id FROM accounts', 'it has a comment'],
    ['SELECT id FROM accounts -- a', 'it has a comment'],
    ['SELECT email AS "count(*)" FROM accounts', 'it has a name in quotes'],
    ['SELECT id FROM groups UNION ALL SELECT group_id FROM seats', 'it joins two answers'],
    ['SELECT name FROM sqlite_master', 'it reads sqlite_master'],
    ['PRAGMA table_info(accounts)', 'it does more than read and change rows'],
    ['DROP TABLE accounts', 'it reads sqlite_master'],
    ['(SELECT id FROM accounts)', 'near "(": syntax error'],
    ['SELECT nope FROM accounts', 'no such column: nope'],
    ['SELECT id FROM accounts; SELECT 1', 'not one statement'],
    ['', 'not one statement'],
  ])('refuses what it cannot read: %s', (sql, why) => {
    expect(problemsOf(sql)).toEqual([`cannot be read: ${why}`]);
  });

  it('reads lower case and VALUES as any other', () => {
    expect(problemsOf('with a as (select email from accounts) select email from a')).toEqual([
      'shows accounts.email, which may be shown only masked',
    ]);
    expect(problemsOf('VALUES ((SELECT name FROM groups))')).toEqual([
      'shows groups.name, which the owner may not see',
    ]);
  });

  it('may end a session and write that down', () => {
    for (const sql of [
      'UPDATE devices SET revoked_at = ?2 WHERE id = ?1',
      'UPDATE devices SET revoked_at = ?2 WHERE account_id = ?1',
      'DELETE FROM devices WHERE account_id = ?1',
      'DELETE FROM invites WHERE created_by = (SELECT account_id FROM devices WHERE id = ?1)',
      'UPDATE guest_grants SET revoked_at = ?2 WHERE device_id = ?1',
      'UPDATE invites SET revoked_at = ?2 WHERE id = ?1',
      'UPDATE accounts SET status = ?2, session_epoch = session_epoch + 1, event_seq = event_seq + 1, updated_at = ?3 WHERE id = ?1',
      'INSERT INTO account_events (account_id, seq, kind, payload, created_at) SELECT id, event_seq, ?2, ?3, ?4 FROM accounts WHERE id = ?1',
    ])
      expect(problemsOf(sql), sql).toEqual([]);
  });

  it('may set nothing else of the schema: each column of each table is tried', () => {
    const settable = [...reader.tables].flatMap(([table, columns]) =>
      columns
        .filter((column) => problemsOf(`UPDATE ${table} SET ${column} = ?1`).length === 0)
        .map((column) => `${table}.${column}`),
    );
    // A longer list is a new right of the owner, never a repair of this test.
    expect(settable.sort()).toEqual([
      'accounts.event_seq',
      'accounts.rev',
      'accounts.session_epoch',
      'accounts.status',
      'accounts.updated_at',
      'devices.revoked_at',
      'guest_grants.revoked_at',
      'invites.revoked_at',
    ]);
    expect(problemsOf('UPDATE accounts SET email = ?1')).toEqual([
      'sets accounts.email, which no statement of the owner may',
    ]);
  });
});

describe('the words that only some files have', () => {
  const known = { "'owner'": { 'mw/level.ts': 1 }, role: {}, LEDGER: { 'deps.ts': 1 } };
  const good = [
    { path: 'deps.ts', text: 'const db = env.LEDGER;' },
    { path: 'mw/level.ts', text: "// owner, role\nconst owner = level === 'owner';" },
    { path: 'routes.ts', text: "export const ROUTES = [defineRoute({ auth: 'owner' })];" },
  ];
  const problemsWith = (path: string, text: string): string[] =>
    wordProblems([...good.filter((file) => file.path !== path), { path, text }], known).map(
      (problem) => problem.replace(/: see .*/, ''),
    );

  it('pass where they belong', () => {
    expect(wordProblems(good, known)).toEqual([]);
  });

  it.each([
    ['handlers/a.ts', "requireLevel(ctx, 'owner')", `handlers/a.ts has 'owner' 1 times, not 0`],
    ['handlers/a.ts', 'const { role } = ctx.session;', 'handlers/a.ts has role 1 times, not 0'],
    ['handlers/a.ts', 'env.LEDGER.prepare(q)', 'handlers/a.ts has LEDGER 1 times, not 0'],
    ['mw/level.ts', '', `mw/level.ts has 'owner' 0 times, not 1`],
    ['routes.ts', "const x = 'owner';", `routes.ts has 'owner' 1 times, not 0`],
  ])('are found in %s: %s', (path, text, problem) => {
    expect(problemsWith(path, text)).toEqual([problem]);
  });
});
