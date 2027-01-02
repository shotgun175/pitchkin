import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOT_TABLES, lintFile, lintSet } from '../migration-lint.mjs';

const LEDGER = readFileSync(
  join(
    import.meta.dirname,
    '..',
    '..',
    'packages',
    'db',
    'migrations',
    'ledger',
    '0001_ledger.sql',
  ),
  'utf8',
);

/** The statement every migration ends with, recording its number. */
const bump = (n: number): string =>
  `INSERT INTO meta (key, value) VALUES ('schema_version', '${n}') ON CONFLICT (key) DO UPDATE SET value = excluded.value;`;

/** A write plan, as a file that changes data carries it. */
const PLAN = '-- write-plan: 2026-11-02 changes 40 rows, 80,000 to spare\n';

/** Lints one ledger file. */
const lint = (
  name: string,
  text: string,
  apply: 'unverified' | 'atomic' | 'partial' = 'unverified',
): string[] => lintFile('ledger', name, text, apply);

describe('the migration lint (spec 10.10, 12.4, S5)', () => {
  it('passes migration 0001 as written', () => {
    expect(lintSet('ledger', [{ name: '0001_ledger.sql', text: LEDGER }], 'unverified')).toEqual(
      [],
    );
  });

  it('refuses drops and renames outside a contract file', () => {
    const dropped = `${PLAN}DROP TABLE IF EXISTS x;\n${bump(2)}`;
    expect(lint('0002_drop.sql', dropped, 'atomic')).toEqual([
      'ledger/0002_drop.sql: "DROP TABLE IF EXISTS" drops something; only a *_contract.sql file of a later release may (spec 10.10)',
    ]);
    expect(lint('0002_drop_contract.sql', dropped, 'atomic')).toEqual([]);
    expect(
      lint(
        '0002_rename.sql',
        `ALTER TABLE ops RENAME COLUMN kind TO type;\n${bump(2)}`,
        'atomic',
      )[0],
    ).toMatch(/renames something/);
  });

  it('asks for a write plan to rename a table, and none to rename a column', () => {
    const renamed = `ALTER TABLE notes RENAME TO memos;\n${bump(2)}`;
    expect(lint('0002_x_contract.sql', renamed, 'atomic')).toEqual([
      expect.stringMatching(/renames the table notes; add "-- write-plan/),
    ]);
    expect(lint('0002_x_contract.sql', `${PLAN}${renamed}`, 'atomic')).toEqual([]);
    for (const what of ['COLUMN kind TO type', 'kind TO type'])
      expect(
        lint('0002_x_contract.sql', `ALTER TABLE ops RENAME ${what};\n${bump(2)}`, 'atomic'),
      ).toEqual([]);
  });

  it('counts the new name of a renamed table as a table that exists', () => {
    // CREATE TABLE IF NOT EXISTS does nothing here, so the unique index meets the rows of seats.
    const rename = 'ALTER TABLE seats RENAME TO people;\n';
    const reuse =
      'CREATE TABLE IF NOT EXISTS people (id TEXT NULL);\nCREATE UNIQUE INDEX IF NOT EXISTS people_id ON people (id);\n';
    expect(lint('0002_x.sql', `${PLAN}${rename}${reuse}${bump(2)}`, 'atomic')).toEqual([
      expect.stringMatching(/renames something/),
      expect.stringMatching(/fails on rows that repeat a value/),
    ]);
    const files = [
      { name: '0001_x_contract.sql', text: `${PLAN}${rename}${bump(1)}` },
      { name: '0002_y.sql', text: `${reuse}${bump(2)}` },
    ];
    expect(lintSet('ledger', files, 'atomic')).toEqual([
      expect.stringMatching(/^ledger\/0002_y\.sql: .*fails on rows that repeat a value/),
    ]);
  });

  it('refuses a new NOT NULL column without a default', () => {
    expect(
      lint('0002_add.sql', `ALTER TABLE ops ADD COLUMN x TEXT NOT NULL;\n${bump(2)}`, 'atomic')[0],
    ).toMatch(/NOT NULL column needs a DEFAULT/);
    expect(
      lint(
        '0002_add.sql',
        `ALTER TABLE ops ADD COLUMN x TEXT NOT NULL DEFAULT 'a';\n${bump(2)}`,
        'atomic',
      ),
    ).toEqual([]);
    expect(
      lint('0002_add.sql', `ALTER TABLE ops ADD COLUMN x TEXT NULL;\n${bump(2)}`, 'atomic'),
    ).toEqual([]);
  });

  it('asks for a dated write plan before indexing a hot table or touching all its rows (S5)', () => {
    expect(
      lint('0002_idx.sql', `CREATE INDEX IF NOT EXISTS ops_kind ON ops (kind);\n${bump(2)}`)[0],
    ).toMatch(/write-plan: YYYY-MM-DD/);
    const planned = `-- write-plan: 2026-11-02 ran at 03:00 UTC with 80,000 rows of headroom\nCREATE INDEX IF NOT EXISTS ops_kind ON ops (kind);\n${bump(2)}`;
    expect(lint('0002_idx.sql', planned)).toEqual([]);
    expect(lint('0002_upd.sql', `UPDATE devices SET ops_n = 0;\n${bump(2)}`, 'atomic')[0]).toMatch(
      /write-plan/,
    );
    expect(
      lint(
        '0002_upd.sql',
        `${PLAN}UPDATE devices SET ops_n = 0 WHERE ops_day < '2026-01-01';\n${bump(2)}`,
        'atomic',
      ),
    ).toEqual([]);
    expect(lint('0002_del.sql', `DELETE FROM entities;\n${bump(2)}`, 'atomic')[0]).toMatch(
      /write-plan/,
    );
  });

  it('allows an index on a table the same file creates, and on a table that is not hot', () => {
    const created = `CREATE TABLE IF NOT EXISTS notes (id TEXT NOT NULL, PRIMARY KEY (id));\nCREATE INDEX IF NOT EXISTS notes_id ON notes (id);\n${bump(2)}`;
    expect(lint('0002_notes.sql', created)).toEqual([]);
    expect(
      lint(
        '0002_idx.sql',
        `CREATE INDEX IF NOT EXISTS counters_x ON counters (expires_at);\n${bump(2)}`,
      ),
    ).toEqual([]);
  });

  it('refuses transaction control and triggers', () => {
    expect(lint('0002_tx.sql', `BEGIN TRANSACTION;\n${bump(2)}`, 'atomic')[0]).toMatch(
      /controls a transaction/,
    );
    expect(
      lint(
        '0002_trg.sql',
        `CREATE TRIGGER t AFTER INSERT ON ops BEGIN SELECT 1; END;\n${bump(2)}`,
        'atomic',
      ),
    ).toContain(
      'ledger/0002_trg.sql: triggers are not used; the Worker enforces the rules (spec 7.1)',
    );
  });

  it('says why a statement must be safe to run twice in words that need no private plan', () => {
    const problem = lint('0002_x.sql', `CREATE TABLE notes (id TEXT);\n${bump(2)}`)[0];
    expect(problem).toContain('until packages/db/d1-facts.json says that D1 applies a file all or');
    expect(problem).not.toMatch(/smoke|plan 1/i);
  });

  it('refuses a statement that is not safe to run twice until D1 is known to apply a file whole (Review Focus 3)', () => {
    const plain = `CREATE TABLE notes (id TEXT NOT NULL, PRIMARY KEY (id));\n${bump(2)}`;
    expect(lint('0002_notes.sql', plain, 'unverified')[0]).toMatch(/not safe to run twice/);
    expect(lint('0002_notes.sql', plain, 'partial')[0]).toMatch(/not safe to run twice/);
    expect(lint('0002_notes.sql', plain, 'atomic')).toEqual([]);
  });

  it('makes every file end by recording its own number, once', () => {
    expect(lint('0002_v.sql', `CREATE TABLE IF NOT EXISTS t (x TEXT);\n${bump(3)}`)[0]).toMatch(
      /must record its own number, 2/,
    );
    expect(lint('0002_v.sql', 'CREATE TABLE IF NOT EXISTS t (x TEXT);')[0]).toMatch(
      /end with INSERT INTO meta/,
    );
    expect(lint('0002_v.sql', `${bump(2)}\n${bump(2)}`)).toContain(
      'ledger/0002_v.sql: writes schema_version 2 times; write it once, last',
    );
  });

  it('names files NNNN_words.sql and numbers them from 0001 with no gap or repeat', () => {
    expect(lint('2_bad.sql', bump(2))[0]).toMatch(/four digits/);
    expect(lintSet('ledger', [{ name: '0002_x.sql', text: bump(2) }], 'atomic')).toContain(
      'ledger/0002_x.sql: expected number 0001; numbers run from 0001 with no gap or repeat',
    );
  });

  it('knows every table with many rows (S5)', () => {
    expect(HOT_TABLES).toEqual(['ops', 'entities', 'files', 'blobs', 'seats', 'devices']);
  });

  it.each(['ops', 'entities', 'files', 'blobs', 'seats', 'devices'])(
    'asks for a write plan for every whole-table write to %s, however it is written (S5)',
    (table) => {
      for (const sql of [
        `CREATE INDEX IF NOT EXISTS i ON ${table} (x)`,
        `CREATE INDEX IF NOT EXISTS i ON [${table}] (x)`,
        `CREATE INDEX IF NOT EXISTS i ON '${table}' (x)`,
        `CREATE UNIQUE INDEX IF NOT EXISTS main.i ON ${table} (x)`,
        `UPDATE ${table} SET x = 1`,
        `UPDATE ${table} SET x = (SELECT y FROM notes WHERE notes.id = 1)`,
        `UPDATE OR IGNORE main.${table.toUpperCase()} SET x = 1`,
        `UPDATE "main"."${table}" SET x = 1`,
        `UPDATE ${table} SET x = 1 WHERE 1 = 1`,
        `WITH a AS (SELECT 1 AS y WHERE 1) UPDATE ${table} SET x = (SELECT y FROM a)`,
        `DELETE FROM \`${table}\``,
        `WITH RECURSIVE a (y) AS (SELECT 1 WHERE 1) DELETE FROM ${table}`,
        `INSERT INTO ${table} SELECT * FROM notes WHERE id = 1`,
        `INSERT OR REPLACE INTO ${table} SELECT * FROM ${table}`,
        `REPLACE INTO ${table} VALUES (1) UNION ALL SELECT x FROM notes`,
        `INSERT INTO notes (id) SELECT id FROM ${table} WHERE true ON CONFLICT DO NOTHING`,
        `ALTER TABLE ${table} DROP COLUMN x`,
      ]) {
        const text = `${sql};\n${bump(2)}`;
        const problems = lint('0002_x_contract.sql', text, 'atomic');
        expect(problems, sql).toHaveLength(1);
        expect(problems[0], sql).toMatch(/add "-- write-plan: YYYY-MM-DD/);
        const planned = `-- write-plan: 2026-11-02 ran with 80,000 rows of headroom\n${text}`;
        expect(lint('0002_x_contract.sql', planned, 'atomic'), sql).toEqual([]);
      }
    },
  );

  it('asks for a write plan for a write that names the rows it touches too', () => {
    for (const sql of [
      "UPDATE ops SET state = 'void' WHERE group_id = 'g' AND seq = 4",
      'WITH a AS (SELECT 1 AS y) UPDATE main.seats SET rev = 2 WHERE rev = (SELECT y FROM a)',
      'DELETE FROM devices WHERE (expires_at < 5)',
      "INSERT INTO files (owner_id, id, status) VALUES ('o', 'f', 'gone')",
    ]) {
      const text = `${sql};\n${bump(2)}`;
      expect(lint('0002_x.sql', text, 'atomic'), sql).toEqual([
        expect.stringMatching(/changes data in \w+; add "-- write-plan/),
      ]);
      expect(lint('0002_x.sql', `${PLAN}${text}`, 'atomic'), sql).toEqual([]);
    }
  });

  it('asks for a write plan for every UPDATE with a FROM clause (S5)', () => {
    for (const sql of [
      "UPDATE ops SET state = 'void' FROM meta m WHERE m.key = 'x'",
      'UPDATE main.ops AS o SET state = n.state FROM notes n WHERE n.id = o.id',
      'UPDATE "ops" SET state = 1 FROM (SELECT 1 AS y) WHERE y = 1',
    ]) {
      const text = `${sql};\n${bump(2)}`;
      expect(lint('0002_x.sql', text, 'atomic'), sql).toEqual([
        expect.stringMatching(/changes data in ops; add "-- write-plan/),
      ]);
      expect(lint('0002_x.sql', `${PLAN}${text}`, 'atomic'), sql).toEqual([]);
    }
  });

  it('asks for a write plan before replacing every account, which deletes their devices too', () => {
    for (const sql of [
      'INSERT OR REPLACE INTO accounts SELECT * FROM accounts',
      'INSERT OR REPLACE INTO main."accounts" (id) SELECT id FROM notes WHERE id = 1',
      'REPLACE INTO accounts VALUES (1) UNION ALL SELECT x FROM notes',
      'WITH a AS (SELECT 1 AS id) REPLACE INTO accounts (id) SELECT id FROM a',
      "UPDATE OR REPLACE accounts SET email = 'x'",
    ]) {
      const text = `${sql};\n${bump(2)}`;
      expect(lint('0002_x.sql', text, 'atomic'), sql).toEqual([
        expect.stringMatching(/changes data in accounts; add "-- write-plan/),
      ]);
      const planned = `-- write-plan: 2026-11-02 nobody has signed up yet\n${text}`;
      expect(lint('0002_x.sql', planned, 'atomic'), sql).toEqual([]);
    }
  });

  it('asks for a write plan for every change to rows that exist, in any table and any file', () => {
    for (const [sql, table] of [
      ["UPDATE groups SET balances = '{}'", 'groups'],
      ["UPDATE accounts SET status = 'deleted'", 'accounts'],
      ["UPDATE accounts SET role = 'owner' WHERE id = id", 'accounts'],
      ["UPDATE accounts SET locale = 'en' WHERE id = 'a'", 'accounts'],
      ['DELETE FROM guest_grants', 'guest_grants'],
      ['DELETE FROM groups', 'groups'],
      ["DELETE FROM accounts WHERE id = 'a'", 'accounts'],
      ['REPLACE INTO groups SELECT * FROM groups', 'groups'],
      ["REPLACE INTO notes (id) VALUES ('a')", 'notes'],
      ["INSERT OR REPLACE INTO accounts (id) VALUES ('a')", 'accounts'],
      ["INSERT OR REPLACE INTO devices (id) VALUES ('a')", 'devices'],
      ["UPDATE OR REPLACE notes SET id = 'b' WHERE id = 'a'", 'notes'],
      ["INSERT INTO groups (id) VALUES ('g') ON CONFLICT DO NOTHING", 'groups'],
      ['INSERT OR IGNORE INTO accounts SELECT * FROM notes', 'accounts'],
      ['DROP TABLE IF EXISTS groups', 'groups'],
      ['DROP TABLE batch_guard', 'batch_guard'],
    ] as const) {
      const text = `${sql};\n${bump(2)}`;
      const asked = expect.stringContaining(`changes data in ${table}; add "-- write-plan`);
      for (const name of ['0002_x.sql', '0002_x_contract.sql'])
        for (const apply of ['unverified', 'partial', 'atomic'] as const) {
          expect(lint(name, text, apply), `${name} ${apply} ${sql}`).toContainEqual(asked);
          expect(lint(name, `${PLAN}${text}`, apply), sql).not.toContainEqual(asked);
        }
      expect(lint('0002_x_contract.sql', `${PLAN}${text}`, 'atomic'), sql).toEqual([]);
    }
  });

  it('lets a file fill the tables it creates, but not one an earlier file created', () => {
    const fill = (n: number): string =>
      `CREATE TABLE IF NOT EXISTS colors (id TEXT NOT NULL, PRIMARY KEY (id));\nINSERT INTO colors (id) VALUES ('red') ON CONFLICT DO NOTHING;\n${bump(n)}`;
    const first = { name: '0001_colors.sql', text: fill(1) };
    expect(lintSet('ledger', [first], 'unverified')).toEqual([]);
    expect(
      lintSet('ledger', [first, { name: '0002_colors.sql', text: fill(2) }], 'unverified'),
    ).toEqual([expect.stringMatching(/^ledger\/0002_colors\.sql: .*changes data in colors/)]);
    const copied = `CREATE TABLE IF NOT EXISTS colors (id TEXT);\nINSERT INTO colors SELECT id FROM ops;\n${bump(2)}`;
    expect(lint('0002_x.sql', copied, 'atomic')).toEqual([
      expect.stringMatching(/changes data in colors.*write-plan/),
    ]);
    const emptied = `CREATE TABLE IF NOT EXISTS colors (id TEXT);\nDELETE FROM colors;\n${bump(2)}`;
    expect(lint('0002_x.sql', emptied, 'atomic')).toHaveLength(1);
  });

  it('lets a file write meta by a guarded insert or an update of one key, and nothing else', () => {
    for (const sql of [
      "INSERT INTO meta (key, value) VALUES ('a', 'b') ON CONFLICT (key) DO NOTHING",
      "INSERT OR IGNORE INTO meta (key, value) VALUES ('a', 'b')",
      "UPDATE meta SET value = 'b' WHERE key = 'a'",
      "UPDATE main.meta SET value = 'b' WHERE \"key\" = 'a'",
    ])
      expect(lint('0002_x.sql', `${sql};\n${bump(2)}`, 'atomic'), sql).toEqual([]);
    for (const sql of [
      "INSERT INTO meta (key, value) VALUES ('a', 'b')",
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('a', 'b')",
      "REPLACE INTO meta (key, value) VALUES ('a', 'b')",
      "UPDATE meta SET value = 'b'",
      "UPDATE meta SET value = 'b' WHERE key = key",
      "UPDATE meta SET value = 'b' WHERE key <> 'a'",
      "UPDATE meta SET value = 'b' WHERE 'key' = 'key'",
      "UPDATE meta SET value = 'b' WHERE key = 'a' OR 1",
      "UPDATE meta SET value = 'b' WHERE value = 'a'",
      "UPDATE OR REPLACE meta SET key = 'b' WHERE key = 'a'",
      "UPDATE meta SET value = n.body FROM notes n WHERE key = 'a'",
      "DELETE FROM meta WHERE key = 'a'",
      'DROP TABLE meta',
    ])
      expect(lint('0002_x_contract.sql', `${sql};\n${bump(2)}`, 'atomic'), sql).toEqual([
        expect.stringMatching(/changes data in meta; add "-- write-plan/),
      ]);
  });

  it('adds a UNIQUE index to a table that exists only in a contract file', () => {
    const unique = 'CREATE UNIQUE INDEX IF NOT EXISTS groups_name ON groups (name);';
    expect(lint('0002_x.sql', `${unique}\n${bump(2)}`)).toEqual([
      expect.stringMatching(/fails on rows that repeat a value.*_contract\.sql/),
    ]);
    expect(lint('0002_x_contract.sql', `${unique}\n${bump(2)}`)).toEqual([]);
    const own = `CREATE TABLE IF NOT EXISTS groups (name TEXT);\n${unique}\n`;
    expect(lint('0002_x.sql', `${own}${bump(2)}`)).toEqual([]);
    const files = [
      { name: '0001_a.sql', text: `${own}${bump(1)}` },
      { name: '0002_b.sql', text: `${own}${bump(2)}` },
    ];
    expect(lintSet('ledger', files, 'unverified')).toEqual([
      expect.stringMatching(/^ledger\/0002_b\.sql: .*repeat a value/),
    ]);
  });

  it('asks for a write plan before deleting every account, which deletes their devices too', () => {
    for (const sql of [
      'DELETE FROM accounts',
      'DELETE FROM main."accounts" WHERE 1 = 1',
      'WITH a AS (SELECT 1 WHERE 1) DELETE FROM accounts',
    ]) {
      const text = `${sql};\n${bump(2)}`;
      expect(lint('0002_x.sql', text, 'atomic'), sql).toEqual([
        expect.stringMatching(/changes data in accounts; add "-- write-plan/),
      ]);
      const planned = `-- write-plan: 2026-11-02 nobody has signed up yet\n${text}`;
      expect(lint('0002_x.sql', planned, 'atomic'), sql).toEqual([]);
    }
  });

  it.each([...HOT_TABLES, 'accounts'])(
    'asks for a write plan before a contract file drops %s (S5)',
    (table) => {
      const text = `DROP TABLE IF EXISTS ${table};\n${bump(2)}`;
      expect(lint('0002_x_contract.sql', text, 'atomic')).toEqual([
        expect.stringContaining(`changes data in ${table}; add "-- write-plan`),
      ]);
      const planned = `-- write-plan: 2026-11-02 the table is empty\n${text}`;
      expect(lint('0002_x_contract.sql', planned, 'atomic')).toEqual([]);
    },
  );

  it('refuses every statement it cannot read, planned or not, contract file or not', () => {
    for (const sql of [
      'SELECT 1',
      'PRAGMA foreign_keys = OFF',
      'VACUUM',
      'REINDEX ops',
      'EXPLAIN UPDATE ops SET state = 1',
      'WITH a AS (SELECT 1) SELECT * FROM a',
      'UPDATE temp.ops SET state = 1',
      'CREATE TABLE IF NOT EXISTS copy AS SELECT * FROM ops',
      'CREATE TEMP TABLE t (x TEXT)',
      'CREATE VIEW v AS SELECT 1',
      'CREATE VIRTUAL TABLE v USING fts5 (x)',
      'DROP VIEW v',
      'ALTER TABLE ops ALTER COLUMN state DROP NOT NULL',
      'ALTER TABLE ops ADD CONSTRAINT c CHECK (seq > 0)',
      "UPDATE notes SET body = 'never closed",
      'UPDATE notes SET body = (1',
    ]) {
      const text = `${bump(2)}\n-- write-plan: 2026-11-02 checked\n${sql}`;
      const problems = lint('0002_x_contract.sql', text, 'atomic');
      expect(problems[0], sql).toMatch(/is not a statement the lint can read/);
    }
  });

  it('refuses each kind of drop outside a contract file and passes it inside one', () => {
    for (const sql of [
      'DROP TABLE notes',
      'DROP TABLE IF EXISTS main.notes',
      'DROP INDEX notes_kind',
      'DROP INDEX IF EXISTS "notes_kind"',
      'ALTER TABLE notes DROP COLUMN body',
      'ALTER TABLE [notes] DROP body',
    ]) {
      const text = `${PLAN}${sql};\n${bump(2)}`;
      const problems = lint('0002_x.sql', text, 'atomic');
      expect(problems, sql).toHaveLength(1);
      expect(problems[0], sql).toMatch(/drops something/);
      expect(lint('0002_x_contract.sql', text, 'atomic'), sql).toEqual([]);
    }
  });

  it('reads a word in quotes as a name, not as a drop or a rename', () => {
    const text = `CREATE TABLE IF NOT EXISTS notes ("drop" TEXT NULL, "rename" TEXT NULL);\n${bump(2)}`;
    expect(lint('0002_x.sql', text)).toEqual([]);
  });

  it('refuses a new column that SQLite takes on an empty table and refuses once it has rows', () => {
    for (const [column, why] of [
      ['x TEXT NOT NULL DEFAULT NULL', /NOT NULL column needs a DEFAULT/],
      ['x TEXT DEFAULT NULL NOT NULL', /NOT NULL column needs a DEFAULT/],
      ['x TEXT DEFAULT CURRENT_TIMESTAMP', /DEFAULT must be a plain value/],
      ['x TEXT NOT NULL DEFAULT CURRENT_DATE', /DEFAULT must be a plain value/],
      ['x TEXT NOT NULL DEFAULT current_time', /DEFAULT must be a plain value/],
      ["x TEXT NOT NULL DEFAULT (datetime('now'))", /DEFAULT must be a plain value/],
      ['x INTEGER NOT NULL DEFAULT (1)', /DEFAULT must be a plain value/],
      ["x TEXT DEFAULT 'a' REFERENCES groups (id)", /REFERENCES/],
      ['x INTEGER NOT NULL DEFAULT 0 CHECK (x = 1)', /"CHECK"/],
      ['x INTEGER GENERATED ALWAYS AS (seq) STORED', /"GENERATED"/],
      ['x TEXT UNIQUE', /"UNIQUE"/],
    ] as const) {
      for (const name of ['0002_x.sql', '0002_x_contract.sql']) {
        const text = `ALTER TABLE ops ADD COLUMN ${column};\n${bump(2)}`;
        const problems = lint(name, text, 'atomic');
        expect(problems, column).toHaveLength(1);
        expect(problems[0], column).toMatch(why);
      }
    }
  });

  it('passes a new column that is nullable or has a plain default', () => {
    for (const column of [
      'x',
      'x TEXT',
      'x TEXT NULL DEFAULT NULL',
      "x TEXT NOT NULL DEFAULT 'CURRENT_TIMESTAMP'",
      'x INTEGER NOT NULL DEFAULT -1',
      'x REAL DEFAULT +0.5 NOT NULL',
      'x INTEGER NOT NULL DEFAULT TRUE',
      "x BLOB NOT NULL DEFAULT x'00'",
      'x VARCHAR(10, 2) COLLATE NOCASE',
      'x TEXT NULL REFERENCES groups (id) ON DELETE SET NULL',
    ])
      expect(
        lint('0002_x.sql', `ALTER TABLE main.ops ADD ${column};\n${bump(2)}`, 'atomic'),
        column,
      ).toEqual([]);
  });

  it('refuses inserts that change something when they run again', () => {
    for (const sql of [
      "INSERT INTO notes (id, n) VALUES ('a', 1) ON CONFLICT (id) DO UPDATE SET n = n + 1",
      "INSERT INTO notes (id, n) VALUES ('a', 1) ON CONFLICT (id) DO UPDATE SET n = n + excluded.n",
      "INSERT INTO notes (id, n, m) VALUES ('a', 1, 2) ON CONFLICT (id) DO UPDATE SET n = excluded.m",
      "INSERT OR IGNORE INTO notes (id, n) VALUES ('a', 1) ON CONFLICT (id) DO UPDATE SET n = n + 1",
      "INSERT INTO notes (id, body) VALUES ('a', ' ON CONFLICT DO NOTHING')",
      "INSERT OR REPLACE INTO notes (id, n) VALUES ('a', 1)",
      'INSERT INTO notes (id, n) SELECT id, n + 1 FROM notes WHERE true ON CONFLICT (id) DO UPDATE SET n = excluded.n',
      'INSERT INTO notes (id) VALUES (random()) ON CONFLICT DO NOTHING',
      "INSERT INTO notes (id, at) VALUES ('a', CURRENT_TIMESTAMP) ON CONFLICT (id) DO UPDATE SET at = excluded.at",
    ])
      expect(lint('0002_x.sql', `${PLAN}${sql};\n${bump(2)}`), sql).toEqual([
        expect.stringMatching(/not safe to run twice/),
      ]);
  });

  it('refuses two inserts that feed each other, which grow on every run', () => {
    const text = `${PLAN}INSERT INTO a (k) SELECT k + 1 FROM b WHERE true ON CONFLICT DO NOTHING;\nINSERT INTO b (k) SELECT k FROM a WHERE true ON CONFLICT DO NOTHING;\n${bump(2)}`;
    expect(lint('0002_x.sql', text)).toHaveLength(2);
    expect(lint('0002_x.sql', text, 'atomic')).toEqual([]);
  });

  it('exempts an index on a hot table only in the file that first creates the table', () => {
    const text = (n: number): string =>
      `CREATE TABLE IF NOT EXISTS ops (id TEXT NULL);\nCREATE INDEX IF NOT EXISTS ops_id ON ops (id);\n${bump(n)}`;
    const first = { name: '0001_ops.sql', text: text(1) };
    expect(lintSet('ledger', [first], 'unverified')).toEqual([]);
    expect(
      lintSet('ledger', [first, { name: '0002_ops.sql', text: text(2) }], 'unverified'),
    ).toEqual([expect.stringMatching(/^ledger\/0002_ops\.sql: .*write-plan/)]);
  });

  it('asks a receipts file for no schema_version, as those databases have no meta table (spec 7.4)', () => {
    const receipts = [
      'CREATE TABLE IF NOT EXISTS blobs (',
      '  file_id TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (file_id, part)',
      ');',
      'CREATE TABLE IF NOT EXISTS slot_meta (',
      '  environment TEXT NOT NULL, slot INTEGER NOT NULL, PRIMARY KEY (slot)',
      ');',
    ].join('\n');
    expect(lintFile('receipts', '0001_init.sql', receipts, 'unverified')).toEqual([]);
    expect(lintFile('receipts', '0001_init.sql', `${receipts}\n${bump(1)}`, 'unverified')).toEqual([
      'receipts/0001_init.sql: names meta, which a receipt database does not have (spec 7.4)',
    ]);
    expect(lint('0002_x.sql', receipts)[0]).toMatch(/end with INSERT INTO meta/);
  });
});
