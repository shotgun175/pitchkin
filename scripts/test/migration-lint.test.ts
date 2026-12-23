import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lintFile, lintSet } from '../migration-lint.mjs';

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
    expect(lint('0002_drop.sql', `DROP TABLE IF EXISTS x;\n${bump(2)}`, 'atomic')).toEqual([
      'ledger/0002_drop.sql: "DROP TABLE IF EXISTS" drops something; only a *_contract.sql file of a later release may (spec 10.10)',
    ]);
    expect(lint('0002_drop_contract.sql', `DROP TABLE IF EXISTS x;\n${bump(2)}`, 'atomic')).toEqual(
      [],
    );
    expect(
      lint(
        '0002_rename.sql',
        `ALTER TABLE ops RENAME COLUMN kind TO type;\n${bump(2)}`,
        'atomic',
      )[0],
    ).toMatch(/renames something/);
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
        `UPDATE devices SET ops_n = 0 WHERE ops_day < '2026-01-01';\n${bump(2)}`,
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
});
