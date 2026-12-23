import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSnapshot, snapshotProblems } from '../db-snapshot.mjs';
import { repoRoot } from '../lib/git.mjs';

const NOTES = [
  'CREATE TABLE IF NOT EXISTS meta (',
  '  key TEXT NOT NULL,',
  '  value TEXT NOT NULL,',
  '  PRIMARY KEY (key)',
  ');',
  '',
  'CREATE TABLE IF NOT EXISTS notes (',
  '  id TEXT NOT NULL,',
  '  body TEXT NULL,',
  '  PRIMARY KEY (id)',
  ');',
  '',
  "INSERT INTO meta (key, value) VALUES ('schema_version', '1')",
  '  ON CONFLICT (key) DO UPDATE SET value = excluded.value;',
  '',
].join('\n');

let parent = '';

afterEach(() => {
  if (parent !== '') rmSync(parent, { recursive: true, force: true });
  parent = '';
});

/** A folder shaped like the repository, with one ledger migration, in a path with a space. */
function project(): string {
  parent = mkdtempSync(join(tmpdir(), 'pitchkin '));
  const root = join(parent, 'pitchkin repo');
  mkdirSync(join(root, 'packages', 'db', 'migrations', 'ledger'), { recursive: true });
  writeFileSync(join(root, 'packages', 'db', 'migrations', 'ledger', '0001_notes.sql'), NOTES);
  return root;
}

describe('db-snapshot (spec 12.4)', () => {
  it('passes a snapshot that matches the migrations', () => {
    const root = project();
    writeFileSync(join(root, 'packages', 'db', 'schema.snapshot.sql'), buildSnapshot(root));
    expect(snapshotProblems(root)).toEqual([]);
  });

  it('fails a missing or stale snapshot', () => {
    const root = project();
    expect(snapshotProblems(root)).toEqual([
      'packages/db/schema.snapshot.sql is missing; run npm run db:snapshot and commit it (spec 12.4)',
    ]);
    writeFileSync(join(root, 'packages', 'db', 'schema.snapshot.sql'), '-- stale\n');
    expect(snapshotProblems(root)).toEqual([
      'packages/db/schema.snapshot.sql differs from what the migrations build; run npm run db:snapshot and commit it (spec 12.4)',
    ]);
  });

  it('leaves out a migration set with no files, as receipts has none until plan 1d', () => {
    const snapshot = buildSnapshot(project());
    expect(snapshot).toContain('-- set: ledger\n');
    expect(snapshot).not.toContain('-- set: receipts');
  });

  it('matches the repository: the tracked snapshot is what the migrations build', () => {
    expect(snapshotProblems(repoRoot())).toEqual([]);
  });
});
