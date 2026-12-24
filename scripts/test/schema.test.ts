import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  describeSchema,
  droppedBy,
  expandOnlyBetween,
  expandOnlyProblems,
  sectionsOf,
  snapshotOf,
} from '../lib/schema.mjs';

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
const BUMP_2 =
  "INSERT INTO meta (key, value) VALUES ('schema_version', '2') ON CONFLICT (key) DO UPDATE SET value = excluded.value;";

/** The shape of a few CREATE statements. */
const shape = (...statements: string[]): ReturnType<typeof describeSchema> =>
  describeSchema(statements);

const NOTES =
  "CREATE TABLE notes (id TEXT NOT NULL, body TEXT NULL, kind TEXT NOT NULL DEFAULT 'a', PRIMARY KEY (id))";
const NOTES_KIND = 'CREATE INDEX notes_kind ON notes (kind)';

describe('the schema snapshot (spec 12.4)', () => {
  it('lists each set, every table and then every index, as SQLite stores them', () => {
    const snapshot = snapshotOf([{ set: 'ledger', texts: [LEDGER] }]);
    const statements = sectionsOf(snapshot).get('ledger') ?? [];
    expect(statements.filter((sql) => sql.startsWith('CREATE TABLE '))).toHaveLength(23);
    expect(statements.filter((sql) => sql.startsWith('CREATE INDEX '))).toHaveLength(10);
    expect(statements[0]).toMatch(/^CREATE TABLE account_events \(/);
    expect(statements.at(-1)).toBe(
      "CREATE INDEX seats_active ON seats (group_id, account_id, id, name) WHERE status = 'active'",
    );
    expect(snapshot.startsWith("-- Pitchkin's database schema")).toBe(true);
    expect(snapshot).not.toContain('IF NOT EXISTS');
    expect(snapshot.endsWith(';\n')).toBe(true);
  });

  it('writes the same text every time, so CI can compare it byte for byte', () => {
    expect(snapshotOf([{ set: 'ledger', texts: [LEDGER] }])).toBe(
      snapshotOf([{ set: 'ledger', texts: [LEDGER] }]),
    );
  });
});

describe('describeSchema', () => {
  it('reads columns, defaults, keys, foreign keys and indexes', () => {
    const ledger = describeSchema(
      sectionsOf(snapshotOf([{ set: 'ledger', texts: [LEDGER] }])).get('ledger') ?? [],
    );
    expect(ledger.tables['seats']?.columns.find((column) => column.name === 'status')).toEqual({
      name: 'status',
      type: 'TEXT',
      notnull: 1,
      dflt_value: "'active'",
      pk: 0,
    });
    expect(ledger.tables['seats']?.foreignKeys).toEqual([
      'account_id > accounts.id ON DELETE SET NULL',
      'group_id > groups.id ON DELETE NO ACTION',
    ]);
    expect(ledger.indexes['devices_account']).toBe(
      'CREATE INDEX devices_account ON devices (account_id) WHERE account_id IS NOT NULL',
    );
  });
});

describe('expandOnlyProblems (spec 10.10)', () => {
  it('passes new tables, new nullable or defaulted columns and new indexes', () => {
    const grown = shape(
      NOTES.replace('PRIMARY KEY', 'pinned INTEGER NULL, PRIMARY KEY'),
      NOTES_KIND,
      'CREATE TABLE tags (id TEXT NOT NULL, PRIMARY KEY (id))',
      'CREATE INDEX notes_body ON notes (body)',
    );
    expect(expandOnlyProblems(shape(NOTES, NOTES_KIND), grown, 'ledger')).toEqual([]);
  });

  it('fails a table, a column or an index that is gone', () => {
    expect(expandOnlyProblems(shape(NOTES, NOTES_KIND), shape(), 'ledger')).toEqual([
      'ledger: table notes is gone; a release only adds (spec 10.10)',
      'ledger: index notes_kind is gone; a release only adds (spec 10.10)',
    ]);
    const lost = shape(NOTES.replace('body TEXT NULL, ', ''), NOTES_KIND);
    expect(expandOnlyProblems(shape(NOTES, NOTES_KIND), lost, 'ledger')).toEqual([
      'ledger: column notes.body is gone; a release only adds (spec 10.10)',
    ]);
  });

  it('fails a changed column, a changed index and a new NOT NULL column without a default', () => {
    const changed = shape(
      "CREATE TABLE notes (id TEXT NOT NULL, body TEXT NULL, kind TEXT NOT NULL DEFAULT 'b', extra TEXT NOT NULL, PRIMARY KEY (id))",
      'CREATE INDEX notes_kind ON notes (kind, body)',
    );
    expect(expandOnlyProblems(shape(NOTES, NOTES_KIND), changed, 'ledger')).toEqual([
      "ledger: column notes.kind changed from TEXT NOT NULL DEFAULT 'a' to TEXT NOT NULL DEFAULT 'b'; released columns never change (spec 10.10)",
      'ledger: new column notes.extra is NOT NULL without a DEFAULT (spec 10.10)',
      'ledger: index notes_kind changed; released indexes never change (spec 10.10)',
    ]);
  });

  it('fails a key that grew and a foreign key that changed', () => {
    const parent = 'CREATE TABLE a (id TEXT NOT NULL, PRIMARY KEY (id))';
    const before = shape(
      parent,
      'CREATE TABLE b (id TEXT NOT NULL, a_id TEXT NOT NULL REFERENCES a (id) ON DELETE CASCADE, PRIMARY KEY (id))',
    );
    const after = shape(
      parent,
      'CREATE TABLE b (id TEXT NOT NULL, a_id TEXT NOT NULL REFERENCES a (id), PRIMARY KEY (id, a_id))',
    );
    expect(expandOnlyProblems(before, after, 'ledger')).toEqual([
      'ledger: column b.a_id changed from TEXT NOT NULL to TEXT NOT NULL (key 2); released columns never change (spec 10.10)',
      'ledger: foreign key b.a_id > a.id ON DELETE CASCADE changed or is gone (spec 10.10)',
    ]);
  });
});

describe('a table built again (spec 10.10)', () => {
  const GUARD = 'CREATE TABLE batch_guard (ok INTEGER NOT NULL CHECK (ok = 1), n TEXT NULL)';
  const again =
    'ledger: table batch_guard was built again with other constraints or options; a release only adds (spec 10.10)';

  it('fails when its constraints or options are not what they were', () => {
    for (const sql of [
      GUARD.replace('ok = 1', 'ok = 2'),
      GUARD.replace('n TEXT NULL', 'n TEXT NULL, UNIQUE (n)'),
      GUARD.replace('n TEXT NULL', 'n TEXT NULL UNIQUE'),
      GUARD.replace(' CHECK (ok = 1)', ''),
      `${GUARD} STRICT`,
    ])
      expect(expandOnlyProblems(shape(GUARD), shape(sql), 'ledger'), sql).toEqual([again]);
    const keyed = 'CREATE TABLE batch_guard (id TEXT NOT NULL, PRIMARY KEY (id))';
    expect(expandOnlyProblems(shape(keyed), shape(`${keyed} WITHOUT ROWID`), 'ledger')).toEqual([
      again,
    ]);
  });

  it('passes the same text laid out another way, added columns and a dropped column', () => {
    const spaced =
      'CREATE TABLE "batch_guard" (\n  ok INTEGER NOT NULL\n    CHECK (ok=1),\n  n TEXT NULL\n)';
    expect(expandOnlyProblems(shape(GUARD), shape(spaced), 'ledger')).toEqual([]);
    for (const sql of [
      'ALTER TABLE batch_guard ADD COLUMN note TEXT NULL',
      "ALTER TABLE batch_guard ADD COLUMN tag TEXT NOT NULL DEFAULT 'a, b)'",
    ])
      expect(expandOnlyProblems(shape(GUARD), shape(GUARD, sql), 'ledger'), sql).toEqual([]);
    const drop = 'ALTER TABLE batch_guard DROP COLUMN n';
    expect(
      expandOnlyProblems(shape(GUARD), shape(GUARD, drop), 'ledger', droppedBy([drop])),
    ).toEqual([]);
  });
});

describe('expandOnlyBetween', () => {
  it('lets a foreign key go only with its column, when a contract file drops that column', () => {
    const tables =
      'CREATE TABLE a (id TEXT NOT NULL, PRIMARY KEY (id));\nCREATE TABLE b (id TEXT NOT NULL, a_id TEXT NULL REFERENCES a (id), c_id TEXT NULL REFERENCES a (id), PRIMARY KEY (id));';
    const drop = 'ALTER TABLE b DROP COLUMN A_ID;';
    const between = (contract: string, dropped: string): string[] =>
      expandOnlyBetween(
        snapshotOf([{ set: 'ledger', texts: [tables] }]),
        snapshotOf([{ set: 'ledger', texts: [tables, contract] }]),
        new Map([['ledger', droppedBy([dropped])]]),
      );
    const lost =
      'ledger: foreign key b.a_id > a.id ON DELETE NO ACTION changed or is gone (spec 10.10)';
    expect(between(drop, drop)).toEqual([]);
    expect(between(drop, 'ALTER TABLE b DROP COLUMN c_id;')).toEqual([
      'ledger: column b.a_id is gone; a release only adds (spec 10.10)',
      lost,
    ]);
    const readded = `${drop}\nALTER TABLE b ADD COLUMN a_id TEXT NULL;`;
    expect(between(readded, readded)).toEqual([lost]);
  });

  it('passes an ADD COLUMN migration, although it rewrites the stored CREATE TABLE text', () => {
    const before = snapshotOf([{ set: 'ledger', texts: [LEDGER] }]);
    const after = snapshotOf([
      { set: 'ledger', texts: [LEDGER, `ALTER TABLE seats ADD COLUMN note TEXT NULL;\n${BUMP_2}`] },
    ]);
    expect(after).not.toBe(before);
    expect(expandOnlyBetween(before, after)).toEqual([]);
  });

  it('fails every table and index of a set that disappears', () => {
    expect(
      expandOnlyBetween(snapshotOf([{ set: 'ledger', texts: [LEDGER] }]), snapshotOf([])),
    ).toHaveLength(33);
  });
});
