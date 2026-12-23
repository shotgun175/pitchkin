import { describe, expect, it } from 'vitest';
import { classify, MIGRATION_NAME, shapeOf, splitStatements } from '../lib/sql.mjs';

describe('splitStatements', () => {
  it('splits on semicolons outside quotes and comments', () => {
    expect(
      splitStatements("-- a; b\nCREATE TABLE t (x TEXT DEFAULT 'a;b'); /* c; */ SELECT 1;"),
    ).toEqual(["CREATE TABLE t (x TEXT DEFAULT 'a;b')", 'SELECT 1']);
  });

  it('keeps a doubled quote inside a literal', () => {
    expect(splitStatements("INSERT INTO t VALUES ('it''s; fine');")).toEqual([
      "INSERT INTO t VALUES ('it''s; fine')",
    ]);
  });

  it('keeps a last statement without its semicolon and drops empty ones', () => {
    expect(splitStatements(';; SELECT 1')).toEqual(['SELECT 1']);
  });
});

describe('splitStatements and bracketed names', () => {
  it('keeps a semicolon inside a bracketed name', () => {
    expect(splitStatements('DROP TABLE [a;b]; SELECT 1')).toEqual(['DROP TABLE [a;b]', 'SELECT 1']);
  });
});

describe('shapeOf', () => {
  it('hides quoted text, collapses whitespace and upper-cases the rest', () => {
    expect(shapeOf("update ops\n  set state = 'drop table'")).toBe("UPDATE OPS SET STATE = '?'");
  });
});

describe('classify', () => {
  it('tells guarded creates from unguarded ones and names their table', () => {
    expect(classify('CREATE TABLE IF NOT EXISTS seats (id TEXT)')).toMatchObject({
      kind: 'create_table',
      table: 'seats',
      guarded: true,
    });
    expect(classify('CREATE TABLE seats (id TEXT)').guarded).toBe(false);
    expect(classify('CREATE UNIQUE INDEX IF NOT EXISTS seats_x ON "seats" (id)')).toMatchObject({
      kind: 'create_index',
      table: 'seats',
      guarded: true,
    });
  });

  it('marks upserts and OR IGNORE inserts as safe to run twice, and plain inserts as not', () => {
    expect(
      classify("insert into meta (key, value) values ('a', 'b') on conflict (key) do nothing")
        .guarded,
    ).toBe(true);
    expect(classify("INSERT OR IGNORE INTO meta (key, value) VALUES ('a', 'b')").guarded).toBe(
      true,
    );
    expect(classify("INSERT INTO meta (key, value) VALUES ('a', 'b')")).toMatchObject({
      kind: 'insert',
      table: 'meta',
      guarded: false,
    });
  });

  it('recognizes column additions, updates, deletes, transactions and triggers', () => {
    expect(classify('ALTER TABLE ops ADD COLUMN x TEXT')).toMatchObject({
      kind: 'add_column',
      table: 'ops',
    });
    expect(classify("UPDATE ops SET state = 'drop'")).toMatchObject({
      kind: 'update',
      table: 'ops',
    });
    expect(classify('DELETE FROM devices WHERE ops_n = 0')).toMatchObject({
      kind: 'delete',
      table: 'devices',
    });
    expect(classify('BEGIN TRANSACTION').kind).toBe('transaction');
    expect(classify('CREATE TRIGGER t AFTER INSERT ON ops BEGIN SELECT 1; END').kind).toBe(
      'trigger',
    );
    expect(classify('SELECT 1').kind).toBe('other');
  });
});

describe('classify on drops', () => {
  it('names what a drop removes', () => {
    expect(classify('DROP TABLE IF EXISTS main."Notes"')).toMatchObject({
      kind: 'drop_table',
      table: 'notes',
      guarded: true,
    });
    expect(classify('DROP INDEX notes_kind')).toMatchObject({
      kind: 'drop_index',
      name: 'notes_kind',
      guarded: false,
    });
    expect(classify('ALTER TABLE notes DROP COLUMN [Body]')).toMatchObject({
      kind: 'drop_column',
      table: 'notes',
      name: 'body',
    });
  });
});

describe('MIGRATION_NAME', () => {
  it('takes four digits, an underscore and lower-case words', () => {
    expect(MIGRATION_NAME.exec('0001_ledger.sql')?.[1]).toBe('0001');
    for (const bad of ['1_ledger.sql', '0001-ledger.sql', '0001_Ledger.sql', '0001_ledger.SQL'])
      expect(MIGRATION_NAME.test(bad), bad).toBe(false);
  });
});
