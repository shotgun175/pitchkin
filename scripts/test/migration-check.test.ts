import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { snapshotOf } from '../lib/schema.mjs';
import { D1_FACTS_PATH } from '../migration-lint.mjs';
import { frozenProblems, releaseProblems, stagingProblems } from '../migration-check.mjs';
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

  it('fails a released migration with only its spacing changed, byte for byte', () => {
    const made = history(RELEASED, 'v0.0.1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (const edited of [`${M1}\n`, M1.replace('  key TEXT', '   key TEXT'), M1.trimEnd()]) {
      made.write(FIRST, edited);
      expect(releaseProblems(made.root)).toEqual([
        `${FIRST} changed since v0.0.1; released migrations are frozen, so add a new migration instead (spec 10.10)`,
      ]);
    }
  });

  it('fails when the snapshot file is missing now', () => {
    const made = history(RELEASED, 'v0.0.1');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    rmSync(join(made.root, SNAPSHOT));
    expect(releaseProblems(made.root)).toEqual([
      `${SNAPSHOT} is missing; run npm run db:snapshot and commit it (spec 12.4)`,
    ]);
  });

  it('fails when the release holds migrations but no snapshot that covers them', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (const snapshot of [
      null,
      '',
      '-- set: ledger\n',
      '-- set: receipts\n\nCREATE TABLE a (x);\n',
    ]) {
      const files: Record<string, string> = { [FIRST]: M1 };
      if (snapshot !== null) files[SNAPSHOT] = snapshot;
      const made = history(files, 'v0.0.1');
      made.write(SNAPSHOT, RELEASED[SNAPSHOT] ?? '');
      expect(releaseProblems(made.root), String(snapshot)).toEqual([
        `v0.0.1 holds ledger migrations, but its ${SNAPSHOT} does not list their tables, so the expand-only check has nothing to compare with (spec 10.10)`,
      ]);
      made.remove();
    }
  });
});

describe('contract files (spec 10.10)', () => {
  const INDEX = 'CREATE INDEX IF NOT EXISTS notes_body ON notes (body);\n';
  const TAGS =
    'CREATE TABLE IF NOT EXISTS tags (id TEXT NOT NULL, label TEXT NULL);\nCREATE INDEX IF NOT EXISTS tags_id ON tags (id);\n';
  const OLD = `${TAGS}${M1}${INDEX}`;
  const CONTRACT = 'packages/db/migrations/ledger/0002_old_contract.sql';

  /** The problems of a release that adds one file to a release that holds notes and tags. */
  function after(path: string, sql: string, snapshotTexts: string[] = [OLD, sql]): string[] {
    const made = history(
      { [FIRST]: OLD, [SNAPSHOT]: snapshotOf([{ set: 'ledger', texts: [OLD] }]) },
      'v0.0.1',
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    made.write(path, sql);
    made.write(SNAPSHOT, snapshotOf([{ set: 'ledger', texts: snapshotTexts }]));
    const problems = releaseProblems(made.root);
    made.remove();
    return problems;
  }

  it('allows exactly the table, index or column that a new contract file drops', () => {
    for (const sql of [
      'DROP TABLE IF EXISTS "Tags";',
      'DROP INDEX main.notes_body;',
      'DROP INDEX notes_body;\nALTER TABLE Notes DROP COLUMN Body;',
    ])
      expect(after(CONTRACT, sql), sql).toEqual([]);
  });

  it('fails anything else that goes or changes with it', () => {
    const gone = (what: string): string =>
      `against v0.0.1: ledger: ${what} is gone; a release only adds (spec 10.10)`;
    const drop = 'DROP INDEX notes_body;';
    expect(after(CONTRACT, drop, [OLD, drop, 'DROP TABLE tags;'])).toEqual([
      gone('table tags'),
      gone('index tags_id'),
    ]);
    expect(after(CONTRACT, 'ALTER TABLE tags RENAME TO labels;')).toEqual([
      gone('table tags'),
      expect.stringMatching(/index tags_id changed/),
    ]);
    expect(after(CONTRACT, 'DROP TABLE tags;\nCREATE TABLE tags (id TEXT NOT NULL);')).toEqual([
      gone('column tags.label'),
    ]);
    expect(after(CONTRACT, `${drop}\nCREATE INDEX notes_body ON notes (id);`)).toEqual([
      expect.stringMatching(/index notes_body changed/),
    ]);
  });

  it('allows no drop from a file without the contract name, or from a contract file already released', () => {
    expect(after('packages/db/migrations/ledger/0002_old.sql', 'DROP TABLE tags;')).toHaveLength(2);
    const drop = 'DROP TABLE IF EXISTS tags;';
    const made = history(
      {
        [FIRST]: OLD,
        [CONTRACT]: drop,
        [SNAPSHOT]: snapshotOf([{ set: 'ledger', texts: [OLD, drop, TAGS] }]),
      },
      'v0.0.2',
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    made.write(SNAPSHOT, snapshotOf([{ set: 'ledger', texts: [OLD, drop] }]));
    expect(releaseProblems(made.root)).toHaveLength(2);
  });
});

describe('stagingProblems (spec 10.10)', () => {
  /** d1-facts.json with stagingApplied as given. */
  const facts = (applied: unknown): string =>
    `${JSON.stringify({ migrationApply: 'unverified', stagingApplied: applied }, null, 2)}\n`;
  const EDITED = M1.replace('  body TEXT NULL,', '  body TEXT NULL,\n  extra TEXT NULL,');
  const changed = (path: string, commit: string): string =>
    `${path} changed since ${commit} on main; the staging database has applied it and never runs a file twice, so put it back and add a new migration instead (spec 10.10)`;

  let logged: string[] = [];

  /**
   * A clone whose origin/main holds migration 0001 and the given facts, in its second commit, with a
   * branch of one empty commit checked out on top.
   */
  function clone(applied: unknown): TempRepo {
    const made = makeTempRepo();
    repo = made;
    logged = [];
    vi.stubEnv('GITHUB_STEP_SUMMARY', '');
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logged.push(line);
    });
    made.write(FIRST, M1);
    made.write(D1_FACTS_PATH, facts(applied));
    commit(made);
    made.run(['commit', '-q', '--allow-empty', '-m', 'second']);
    made.run(['update-ref', 'refs/remotes/origin/main', 'main']);
    made.run(['switch', '-q', '-c', 'feature']);
    made.run(['commit', '-q', '--allow-empty', '-m', 'started']);
    return made;
  }

  /** Commits everything. */
  function commit(made: TempRepo): void {
    made.run(['add', '-A']);
    made.run(['commit', '-q', '-m', 'change']);
  }

  /** The short id of a commit. */
  const short = (made: TempRepo, ref: string): string =>
    made.run(['rev-parse', '--short=12', ref]).trim();

  it('compares nothing while staging has applied nothing, and says so in one line', () => {
    const made = clone(false);
    made.write(FIRST, EDITED);
    commit(made);
    expect(stagingProblems(made.root)).toEqual([]);
    expect(logged).toEqual([
      'migration-check: staging has applied no migration yet (stagingApplied in packages/db/d1-facts.json), so migrations that are not released may still change',
    ]);
  });

  it('refuses a changed or a missing migration on a branch, committed or not', () => {
    const made = clone(true);
    const base = short(made, 'origin/main');
    expect(stagingProblems(made.root)).toEqual([]);
    made.write(FIRST, EDITED);
    expect(stagingProblems(made.root)).toEqual([changed(FIRST, base)]);
    commit(made);
    expect(stagingProblems(made.root)).toEqual([changed(FIRST, base)]);
    made.run(['mv', FIRST, SECOND]);
    expect(stagingProblems(made.root)).toEqual([
      `${FIRST} is at ${base} on main and gone here; the staging database has applied it, so put it back and add a new migration instead (spec 10.10)`,
    ]);
  });

  it('passes a new migration, and one the branch itself added and then changed', () => {
    const made = clone(true);
    made.write(SECOND, M2);
    commit(made);
    made.write(SECOND, `-- reworded\n${M2}`);
    commit(made);
    expect(stagingProblems(made.root)).toEqual([]);
  });

  it('compares the merge commit of a pull request with main, also after main moved on', () => {
    const made = clone(true);
    made.write(FIRST, EDITED);
    commit(made);
    const base = short(made, 'main');
    made.run(['switch', '-q', '--detach', 'main']);
    made.run(['merge', '-q', '--no-ff', '-m', 'merge', 'feature']);
    expect(stagingProblems(made.root)).toEqual([changed(FIRST, base)]);
    const merge = made.run(['rev-parse', 'HEAD']).trim();
    made.run(['switch', '-q', 'main']);
    made.write(SECOND, M2);
    commit(made);
    made.run(['update-ref', 'refs/remotes/origin/main', 'main']);
    made.run(['switch', '-q', '--detach', merge]);
    expect(stagingProblems(made.root)).toEqual([changed(FIRST, base)]);
  });

  it('compares a push to main with the commit before it, by its first parent', () => {
    const made = clone(true);
    made.write(FIRST, EDITED);
    commit(made);
    made.run(['switch', '-q', 'main']);
    const before = short(made, 'main');
    made.run(['merge', '-q', '--no-ff', '-m', 'merge', 'feature']);
    made.run(['update-ref', 'refs/remotes/origin/main', 'main']);
    expect(stagingProblems(made.root)).toEqual([changed(FIRST, before)]);
    made.run(['commit', '-q', '--allow-empty', '-m', 'later']);
    made.run(['update-ref', 'refs/remotes/origin/main', 'main']);
    expect(stagingProblems(made.root)).toEqual([]);
  });

  it('refuses the switch back from true to false, and still compares the files', () => {
    const made = clone(true);
    const base = short(made, 'origin/main');
    made.write(D1_FACTS_PATH, facts(false));
    made.write(FIRST, EDITED);
    expect(stagingProblems(made.root)).toEqual([
      `${D1_FACTS_PATH}: stagingApplied is true at ${base} on main and stays true, because staging cannot take a migration back`,
      changed(FIRST, base),
    ]);
  });

  it('holds the pull request that sets it to true to the files of main', () => {
    const made = clone(false);
    made.write(D1_FACTS_PATH, facts(true));
    expect(stagingProblems(made.root)).toEqual([]);
    made.write(FIRST, EDITED);
    expect(stagingProblems(made.root)).toEqual([changed(FIRST, short(made, 'origin/main'))]);
  });

  it('reads facts on main from before the entry existed, and a root commit, as nothing applied', () => {
    const made = clone(undefined);
    made.write(D1_FACTS_PATH, facts(false));
    expect(stagingProblems(made.root)).toEqual([]);
    made.run(['switch', '-q', '--force', '--detach', 'main~1']);
    made.run(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    made.write(D1_FACTS_PATH, facts(true));
    made.write(FIRST, EDITED);
    expect(stagingProblems(made.root)).toEqual([]);
  });

  it('refuses facts without a true or false, a clone without origin/main and a shallow clone', () => {
    const made = clone(true);
    made.write(D1_FACTS_PATH, facts('yes'));
    expect(() => stagingProblems(made.root)).toThrow(/stagingApplied must be true or false/);
    made.write(D1_FACTS_PATH, facts(false));
    made.run(['update-ref', '-d', 'refs/remotes/origin/main']);
    expect(() => stagingProblems(made.root)).toThrow(
      /no origin\/main.*git fetch origin main:refs\/remotes\/origin\/main/,
    );
    made.write('.git/shallow', `${made.run(['rev-parse', 'HEAD']).trim()}\n`);
    expect(() => stagingProblems(made.root)).toThrow(/shallow/);
  });
});
