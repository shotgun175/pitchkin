import { afterEach, describe, expect, it, vi } from 'vitest';
import { snapshotOf } from '../lib/schema.mjs';
import { frozenProblems, releaseProblems } from '../migration-check.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

const SNAPSHOT = 'packages/db/schema.snapshot.sql';
const FIRST = 'packages/db/migrations/ledger/0001_notes.sql';
const SECOND = 'packages/db/migrations/ledger/0002_pinned.sql';

const M1 = [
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

const M2 = [
  'ALTER TABLE notes ADD COLUMN pinned INTEGER NULL;',
  '',
  "INSERT INTO meta (key, value) VALUES ('schema_version', '2')",
  '  ON CONFLICT (key) DO UPDATE SET value = excluded.value;',
  '',
].join('\n');

/** The files of a release that shipped migration 0001 and its snapshot. */
const RELEASED: Record<string, string> = {
  [FIRST]: M1,
  [SNAPSHOT]: snapshotOf([{ set: 'ledger', texts: [M1] }]),
};

let repo: TempRepo | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  repo?.remove();
  repo = null;
});

/** A repository whose one commit holds the given files, tagged when a tag is given. */
function history(files: Record<string, string>, tag: string | null): TempRepo {
  const made = makeTempRepo();
  repo = made;
  vi.stubEnv('GITHUB_STEP_SUMMARY', '');
  for (const [path, text] of Object.entries(files)) made.write(path, text);
  made.run(['add', '-A']);
  made.run(['commit', '-q', '-m', 'release']);
  if (tag !== null) made.run(['tag', tag]);
  return made;
}

describe('frozenProblems (spec 10.10)', () => {
  it('passes unchanged released migrations and fails one that changed or is gone', () => {
    const released = new Map([
      ['a/0001_x.sql', 'one\n'],
      ['a/0002_y.sql', 'two\n'],
    ]);
    expect(
      frozenProblems(
        'v0.0.1',
        released,
        new Map([
          ['a/0001_x.sql', 'one\n'],
          ['a/0002_y.sql', 'two\n'],
        ]),
      ),
    ).toEqual([]);
    expect(
      frozenProblems(
        'v0.0.1',
        released,
        new Map([
          ['a/0001_x.sql', 'one!\n'],
          ['a/0002_y.sql', null],
        ]),
      ),
    ).toEqual([
      'a/0001_x.sql changed since v0.0.1; released migrations are frozen, so add a new migration instead (spec 10.10)',
      'a/0002_y.sql was released in v0.0.1 and is gone; released migrations are frozen (spec 10.10)',
    ]);
  });
});

describe('releaseProblems (spec 10.10, 12.4)', () => {
  it('passes before the first release and says so in the summary', () => {
    const made = history(RELEASED, null);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(releaseProblems(made.root)).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      'migration-check: no v* tag yet, so there is no released schema to compare with',
    );
  });

  it('passes a release that shipped no schema yet', () => {
    const made = history({ 'README.md': 'x\n' }, 'v0.0.1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (const [path, text] of Object.entries(RELEASED)) made.write(path, text);
    expect(releaseProblems(made.root)).toEqual([]);
  });

  it('passes a new migration that only adds', () => {
    const made = history(RELEASED, 'v0.0.1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    made.write(SECOND, M2);
    made.write(SNAPSHOT, snapshotOf([{ set: 'ledger', texts: [M1, M2] }]));
    expect(releaseProblems(made.root)).toEqual([]);
  });

  it('fails a released migration that was edited', () => {
    const made = history(RELEASED, 'v0.0.1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    made.write(FIRST, M1.replace('  body TEXT NULL,', '  body TEXT NULL,\n  extra TEXT NULL,'));
    expect(releaseProblems(made.root)).toEqual([
      `${FIRST} changed since v0.0.1; released migrations are frozen, so add a new migration instead (spec 10.10)`,
    ]);
  });

  it('fails a schema that lost a column since the release', () => {
    const made = history(RELEASED, 'v0.0.1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    made.write(
      SNAPSHOT,
      snapshotOf([{ set: 'ledger', texts: [M1.replace('  body TEXT NULL,\n', '')] }]),
    );
    expect(releaseProblems(made.root)).toEqual([
      'against v0.0.1: ledger: column notes.body is gone; a release only adds (spec 10.10)',
    ]);
  });
});
