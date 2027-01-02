import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AMENDMENTS_PATH,
  APPEND_ONLY,
  appendOnlyProblems,
  lostAmendments,
  parseAmendments,
  releasedFixtureProblems,
  unlistedFixtures,
} from '../append-only.mjs';
import { repoRoot } from '../lib/git.mjs';
import { isShallow } from '../lib/release.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

const CASE = 'packages/engine/test/golden/cases/equal-three-ways.json';
const NEW_CASE = 'packages/engine/test/golden/cases/shares-two-one.json';
const INDEX = 'packages/engine/test/golden/cases/index.ts';
const OP = 'packages/engine/test/upcast/v1/group.create.json';
const STATE = 'packages/engine/test/upcast/eng/1/expense.equal.json';
const FIXTURES = 'packages/engine/test/upcast/fixtures.ts';
/** Rows of the authorization matrix, which its tests read themselves. */
const ROWS = 'apps/worker/test/authz/rows/sync/undo.json';
const NEW_ROWS = 'apps/worker/test/authz/rows/sync/redact.json';
/** The index of the golden cases: each case imported and listed. */
const INDEX_TEXT = [
  "import equalThreeWays from './equal-three-ways.json';",
  '',
  'export const GOLDEN_CASES: Readonly<Record<string, unknown>> = {',
  "  'equal-three-ways': equalThreeWays,",
  '};',
  '',
].join('\n');
/** The index of the frozen fixtures, in the same form. */
const FIXTURES_TEXT = [
  "import eng1Equal from './eng/1/expense.equal.json';",
  "import v1GroupCreate from './v1/group.create.json';",
  '',
  'export const OP_FIXTURES = {',
  "  1: { 'group.create': v1GroupCreate },",
  '};',
  '',
  'export const ENGINE_STATES = {',
  '  1: {',
  '    equal: eng1Equal,',
  '  },',
  '};',
  '',
].join('\n');
/** Why the answer of a row changed, for its amendment. */
const RULE =
  'A guest may no longer undo what an account did, since the rule on guests was changed.';
const WHY =
  'The hand arithmetic gave the leftover cent to seat 1, but the rotation starts at seat 2.';

/** amendments.json holding the given entries. */
function amendmentsText(entries: unknown[]): string {
  return `${JSON.stringify({ amendments: entries }, null, 2)}\n`;
}

/** The problem for a golden case or a row that changed with no amendment naming it and the tag. */
function changedCase(tag: string, file = CASE): string {
  return `${file} changed since ${tag} and ${AMENDMENTS_PATH} has no entry for it with tag ${tag}; a released golden value or matrix row changes only with a dated, explained amendment (spec 12.3)`;
}

/** The files of a release: one golden case, one frozen op, one frozen state, their indexes, no amendments. */
const RELEASED: Record<string, string> = {
  [CASE]: '{ "owed": { "a": 334, "b": 333, "c": 333 } }\n',
  [INDEX]: INDEX_TEXT,
  [FIXTURES]: FIXTURES_TEXT,
  [OP]: '{ "kind": "group.create", "schema_v": 1 }\n',
  [STATE]: '{ "owed": { "a": 500, "b": 500 } }\n',
  [AMENDMENTS_PATH]: amendmentsText([]),
};

let repo: TempRepo | null = null;
/** The summary lines the check printed since the last history(). */
let logged: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  repo?.remove();
  repo = null;
});

/** A repository whose one commit holds the given files, tagged when a tag is given; summary lines are collected in logged. */
function history(files: Record<string, string>, tag: string | null): TempRepo {
  const made = makeTempRepo();
  repo = made;
  logged = [];
  vi.stubEnv('GITHUB_STEP_SUMMARY', '');
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    logged.push(line);
  });
  for (const [path, text] of Object.entries(files)) made.write(path, text);
  made.run(['add', '-A']);
  made.run(['commit', '-q', '-m', 'release']);
  if (tag !== null) made.run(['tag', tag]);
  return made;
}

describe('parseAmendments (spec 12.3)', () => {
  it('reads the empty list and a well-formed entry', () => {
    expect(parseAmendments(amendmentsText([]))).toEqual({ amendments: [], problems: [] });
    const entry = { date: '2026-11-02', file: CASE, tag: 'v0.0.3', why: WHY };
    expect(parseAmendments(amendmentsText([entry]))).toEqual({ amendments: [entry], problems: [] });
  });

  it('reads an entry for a row of the authorization matrix', () => {
    const entry = { date: '2027-02-01', file: ROWS, tag: 'v0.1.0', why: RULE };
    expect(parseAmendments(amendmentsText([entry]))).toEqual({ amendments: [entry], problems: [] });
  });

  it('refuses broken JSON, a missing list and malformed entries', () => {
    expect(parseAmendments('{').problems).toEqual([`${AMENDMENTS_PATH} is not valid JSON`]);
    expect(parseAmendments('{}').problems).toEqual([
      `${AMENDMENTS_PATH} needs an "amendments" list`,
    ]);
    const bad = amendmentsText([
      { date: '2026-11-02', file: CASE, tag: 'v0.0.3', why: WHY, note: 'x' },
      { date: '2 Nov 2026', file: OP, tag: 'latest', why: 'fixed' },
      5,
    ]);
    expect(parseAmendments(bad)).toEqual({
      amendments: [],
      problems: [
        `${AMENDMENTS_PATH} entry 1 has the keys date, file, note, tag, why; it needs exactly date, file, tag and why`,
        `${AMENDMENTS_PATH} entry 2: date is the day of the change, YYYY-MM-DD`,
        `${AMENDMENTS_PATH} entry 2: file is a golden case or a matrix row file, a path under packages/engine/test/golden/cases/ or apps/worker/test/authz/rows/ ending in .json`,
        `${AMENDMENTS_PATH} entry 2: tag is the release the change was compared with, vX.Y.Z`,
        `${AMENDMENTS_PATH} entry 2: why explains the new hand arithmetic or the changed rule in at least 40 characters (spec 12.3)`,
        `${AMENDMENTS_PATH} entry 3 is not an object`,
      ],
    });
  });
});

describe('appendOnlyProblems (spec 12.11)', () => {
  const released = new Map([
    [CASE, 'case\n'],
    [OP, 'op\n'],
  ]);

  it('passes released fixtures that are unchanged', () => {
    const current = new Map<string, string | null>([
      [CASE, 'case\n'],
      [OP, 'op\n'],
    ]);
    expect(appendOnlyProblems('v0.0.1', released, current, [])).toEqual([]);
  });

  it('fails a released fixture that is gone, amended or not', () => {
    const current = new Map<string, string | null>([
      [CASE, null],
      [OP, null],
    ]);
    const amendment = { date: '2026-11-02', file: CASE, tag: 'v0.0.1', why: WHY };
    expect(appendOnlyProblems('v0.0.1', released, current, [amendment])).toEqual([
      `${CASE} was released in v0.0.1 and is gone; released fixtures are append-only (spec 12.11)`,
      `${OP} was released in v0.0.1 and is gone; released fixtures are append-only (spec 12.11)`,
    ]);
  });

  it('passes a changed golden case only with an amendment naming the file and the tag it was compared with', () => {
    const current = new Map<string, string | null>([
      [CASE, 'case, corrected\n'],
      [OP, 'op\n'],
    ]);
    const amendment = { date: '2026-11-02', file: CASE, tag: 'v0.0.1', why: WHY };
    expect(appendOnlyProblems('v0.0.1', released, current, [])).toEqual([changedCase('v0.0.1')]);
    expect(appendOnlyProblems('v0.0.1', released, current, [amendment])).toEqual([]);
    expect(appendOnlyProblems('v0.0.2', released, current, [amendment])).toEqual([
      changedCase('v0.0.2'),
    ]);
  });

  it('fails a changed upcaster fixture even with an amendment, because frozen fixtures never change', () => {
    const current = new Map<string, string | null>([
      [CASE, 'case\n'],
      [OP, 'op, edited\n'],
    ]);
    const amendment = { date: '2026-11-02', file: OP, tag: 'v0.0.1', why: WHY };
    expect(appendOnlyProblems('v0.0.1', released, current, [amendment])).toEqual([
      `${OP} changed since v0.0.1; this fixture is frozen, so add a new one instead (spec 12.11)`,
    ]);
  });
});

describe('lostAmendments', () => {
  it('passes kept and added entries and fails one that was removed or edited', () => {
    const first = { date: '2026-11-02', file: CASE, tag: 'v0.0.1', why: WHY };
    const second = { date: '2026-12-01', file: NEW_CASE, tag: 'v0.0.2', why: WHY };
    expect(lostAmendments('v0.0.2', [first], [first, second])).toEqual([]);
    expect(
      lostAmendments('v0.0.2', [first], [{ ...first, why: `${WHY} Edited.` }, second]),
    ).toEqual([
      `${AMENDMENTS_PATH}: the entry of 2026-11-02 for ${CASE} was released in v0.0.2 and is gone or changed; amendments are append-only too (spec 12.11)`,
    ]);
  });
});

describe('unlistedFixtures (spec 12.3, 12.11)', () => {
  const unlisted = (path: string, index: string): string =>
    `${path} is not imported and listed in ${index}, so no test reads it; import it there and add it to its list (spec 12.3)`;

  /** What the check says once the given files replace those of the release; it needs no git. */
  function after(files: Record<string, string>): string[] {
    const made = repo ?? makeTempRepo();
    repo = made;
    for (const [path, text] of Object.entries({ ...RELEASED, ...files })) made.write(path, text);
    return unlistedFixtures(made.root);
  }

  it('passes when every fixture is imported and listed', () => {
    expect(after({})).toEqual([]);
  });

  it('is part of the check, with and without a release tag', () => {
    const made = history(RELEASED, null);
    made.write(INDEX, '');
    expect(releasedFixtureProblems(made.root)).toEqual([unlisted(CASE, INDEX)]);
    made.run(['tag', 'v0.0.1']);
    expect(releasedFixtureProblems(made.root)).toEqual([unlisted(CASE, INDEX)]);
  });

  it('fails a fixture whose import line is gone, or whose list entry is gone with the import kept', () => {
    expect(after({ [INDEX]: INDEX_TEXT.replace(/import.*\n/, '') })).toEqual([
      unlisted(CASE, INDEX),
    ]);
    for (const entry of [
      '',
      "  // 'equal-three-ways': equalThreeWays,\n",
      "  /* 'equal-three-ways': equalThreeWays, */\n",
    ])
      expect(after({ [INDEX]: INDEX_TEXT.replace(/ {2}'equal.*\n/, entry) }), entry).toEqual([
        unlisted(CASE, INDEX),
      ]);
    expect(
      after({
        [INDEX]: `${INDEX_TEXT.replace(/ {2}'equal.*\n/, '')}export const RETIRED = {\n  x: equalThreeWays,\n};\n`,
      }),
    ).toEqual([unlisted(CASE, INDEX)]);
    expect(after({ [FIXTURES]: FIXTURES_TEXT.replace(/ +equal: .*\n/, '') })).toEqual([
      unlisted(STATE, FIXTURES),
    ]);
    expect(after({ [FIXTURES]: FIXTURES_TEXT.replace(/import v1.*\n/, '') })).toEqual([
      unlisted(OP, FIXTURES),
    ]);
  });

  it('fails a new file that no index names, and an import of a file that is not there', () => {
    expect(
      after({ [INDEX]: `import sharesTwoOne from './shares-two-one.json';\n${INDEX_TEXT}` }),
    ).toEqual([`${INDEX} imports ${NEW_CASE}, which is not there (spec 12.3)`]);
    expect(after({ [NEW_CASE]: '{}\n' })).toEqual([unlisted(NEW_CASE, INDEX)]);
  });

  it('fails every fixture of a folder whose index is gone', () => {
    after({});
    const made = repo as TempRepo;
    rmSync(join(made.root, FIXTURES));
    expect(unlistedFixtures(made.root)).toEqual([
      unlisted(STATE, FIXTURES),
      unlisted(OP, FIXTURES),
    ]);
  });
});

describe('releasedFixtureProblems (spec 12.11)', () => {
  it('passes before the first release and says so in the summary', () => {
    const made = history(RELEASED, null);
    expect(releasedFixtureProblems(made.root)).toEqual([]);
    expect(logged).toContain(
      'append-only: no v* tag yet, so there are no released fixtures to compare with',
    );
  });

  it('checks the amendments file even before the first release', () => {
    const made = history({ ...RELEASED, [AMENDMENTS_PATH]: '{}\n' }, null);
    expect(releasedFixtureProblems(made.root)).toEqual([
      `${AMENDMENTS_PATH} needs an "amendments" list`,
    ]);
    made.run(['rm', '-q', AMENDMENTS_PATH]);
    expect(releasedFixtureProblems(made.root)).toEqual([
      `${AMENDMENTS_PATH} is missing; it records explained changes to released golden cases (spec 12.3)`,
    ]);
  });

  it('passes a release that shipped no fixtures yet, with a summary line for each folder', () => {
    const made = history({ 'README.md': 'x\n' }, 'v0.0.1');
    for (const [path, text] of Object.entries(RELEASED)) made.write(path, text);
    expect(releasedFixtureProblems(made.root)).toEqual([]);
    for (const { folder } of APPEND_ONLY) {
      expect(logged).toContain(
        `append-only: v0.0.1 has no ${folder}, so its fixtures are compared from the next release`,
      );
    }
  });

  it('passes new fixtures and a grown index, and says what it compared', () => {
    const made = history(RELEASED, 'v0.0.1');
    made.write(NEW_CASE, '{ "owed": { "a": 667, "b": 333 } }\n');
    made.write(
      INDEX,
      `import sharesTwoOne from './shares-two-one.json';\n${INDEX_TEXT.replace('};', "  'shares-two-one': sharesTwoOne,\n};")}`,
    );
    expect(releasedFixtureProblems(made.root)).toEqual([]);
    expect(logged).toContain(
      'append-only: against v0.0.1 the 3 released fixture(s) are unchanged or amended',
    );
  });

  it('fails an edited golden case until an amendment names it and the tag', () => {
    const made = history(RELEASED, 'v0.0.1');
    made.write(CASE, '{ "owed": { "a": 333, "b": 334, "c": 333 } }\n');
    expect(releasedFixtureProblems(made.root)).toEqual([changedCase('v0.0.1')]);
    made.write(
      AMENDMENTS_PATH,
      amendmentsText([{ date: '2026-11-02', file: CASE, tag: 'v0.0.1', why: WHY }]),
    );
    expect(releasedFixtureProblems(made.root)).toEqual([]);
  });

  it('compares the rows of the authorization matrix: new files pass, a changed one needs an amendment', () => {
    const made = history({ ...RELEASED, [ROWS]: '{ "own": { "guest": "ok" } }\n' }, 'v0.1.0');
    made.write(NEW_ROWS, '{ "own": {} }\n');
    expect(releasedFixtureProblems(made.root)).toEqual([]);
    made.write(ROWS, '{ "own": { "guest": "403 forbidden" } }\n');
    expect(releasedFixtureProblems(made.root)).toEqual([changedCase('v0.1.0', ROWS)]);
    const entry = { date: '2027-02-01', file: ROWS, tag: 'v0.1.0', why: RULE };
    made.write(AMENDMENTS_PATH, amendmentsText([entry]));
    expect(releasedFixtureProblems(made.root)).toEqual([]);
    made.run(['rm', '-q', '-f', ROWS]);
    expect(releasedFixtureProblems(made.root)).toEqual([
      `${ROWS} was released in v0.1.0 and is gone; released fixtures are append-only (spec 12.11)`,
    ]);
  });

  it('fails a deleted golden case and an edited or deleted upcaster fixture', () => {
    const made = history(RELEASED, 'v0.0.1');
    made.write(OP, '{ "kind": "group.create", "schema_v": 2 }\n');
    made.run(['rm', '-q', CASE, STATE]);
    made.write(INDEX, 'export const GOLDEN_CASES = {\n};\n');
    made.write(
      FIXTURES,
      FIXTURES_TEXT.replace(/import eng1Equal.*\n/, '').replace(/ +equal: .*\n/, ''),
    );
    expect(releasedFixtureProblems(made.root)).toEqual([
      `${CASE} was released in v0.0.1 and is gone; released fixtures are append-only (spec 12.11)`,
      `${STATE} was released in v0.0.1 and is gone; released fixtures are append-only (spec 12.11)`,
      `${OP} changed since v0.0.1; this fixture is frozen, so add a new one instead (spec 12.11)`,
    ]);
  });

  it('fails an amendment removed after its release', () => {
    const entry = { date: '2026-11-02', file: CASE, tag: 'v0.0.1', why: WHY };
    const made = history({ ...RELEASED, [AMENDMENTS_PATH]: amendmentsText([entry]) }, 'v0.0.2');
    made.write(AMENDMENTS_PATH, amendmentsText([]));
    expect(releasedFixtureProblems(made.root)).toEqual([
      `${AMENDMENTS_PATH}: the entry of 2026-11-02 for ${CASE} was released in v0.0.2 and is gone or changed; amendments are append-only too (spec 12.11)`,
    ]);
  });

  it('refuses a shallow clone, where a missing tag cannot be told from no release (Review Focus 4)', () => {
    const made = history(RELEASED, 'v0.0.1');
    made.write('.git/shallow', `${made.run(['rev-parse', 'HEAD']).trim()}\n`);
    expect(isShallow(made.root)).toBe(true);
    expect(() => releasedFixtureProblems(made.root)).toThrow(/shallow/);
  });
});

describe('the repository', () => {
  it('has every append-only folder and a well-formed amendments file, without reading tags', () => {
    const root = repoRoot();
    for (const { folder } of APPEND_ONLY) expect(existsSync(join(root, folder)), folder).toBe(true);
    expect(parseAmendments(readFileSync(join(root, AMENDMENTS_PATH), 'utf8')).problems).toEqual([]);
    expect(unlistedFixtures(root)).toEqual([]);
  });
});
