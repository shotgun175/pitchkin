import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AMENDMENTS_PATH,
  APPEND_ONLY,
  appendOnlyProblems,
  lostAmendments,
  parseAmendments,
  releasedFixtureProblems,
} from '../append-only.mjs';
import { repoRoot } from '../lib/git.mjs';
import { isShallow } from '../lib/release.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

const CASE = 'packages/engine/test/golden/cases/equal-three-ways.json';
const NEW_CASE = 'packages/engine/test/golden/cases/shares-two-one.json';
const INDEX = 'packages/engine/test/golden/cases/index.ts';
const OP = 'packages/engine/test/upcast/v1/group.create.json';
const STATE = 'packages/engine/test/upcast/eng/1/expense.equal.json';
const INDEX_TEXT = "import equalThreeWays from './equal-three-ways.json';\n";
const WHY =
  'The hand arithmetic gave the leftover cent to seat 1, but the rotation starts at seat 2.';

/** amendments.json holding the given entries. */
function amendmentsText(entries: unknown[]): string {
  return `${JSON.stringify({ amendments: entries }, null, 2)}\n`;
}

/** The problem for a golden case that changed with no amendment naming it and the tag. */
function changedCase(tag: string): string {
  return `${CASE} changed since ${tag} and ${AMENDMENTS_PATH} has no entry for it with tag ${tag}; a released golden value changes only with a dated, explained amendment (spec 12.3)`;
}

/** The files of a release: one golden case and its index, one frozen op, one frozen state, no amendments. */
const RELEASED: Record<string, string> = {
  [CASE]: '{ "owed": { "a": 334, "b": 333, "c": 333 } }\n',
  [INDEX]: INDEX_TEXT,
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
        `${AMENDMENTS_PATH} entry 2: file is a golden case, a path under packages/engine/test/golden/cases/ ending in .json`,
        `${AMENDMENTS_PATH} entry 2: tag is the release the change was compared with, vX.Y.Z`,
        `${AMENDMENTS_PATH} entry 2: why explains the new hand arithmetic in at least 40 characters (spec 12.3)`,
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

describe('releasedFixtureProblems (spec 12.11; plan 1b settles 18.6)', () => {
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
    made.write(INDEX, `${INDEX_TEXT}import sharesTwoOne from './shares-two-one.json';\n`);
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

  it('fails a deleted golden case and an edited or deleted upcaster fixture', () => {
    const made = history(RELEASED, 'v0.0.1');
    made.write(OP, '{ "kind": "group.create", "schema_v": 2 }\n');
    made.run(['rm', '-q', CASE, STATE]);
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
  });
});
