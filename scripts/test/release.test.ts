import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { repoRoot } from '../lib/git.mjs';
import { FIRST_RELEASE_PATH, filesAtRef, isShallow, releaseTag, summary } from '../lib/release.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

let repo: TempRepo | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  repo?.remove();
  repo = null;
});

/** A repository with one commit that holds the given files. */
function committed(files: Record<string, string>): TempRepo {
  const made = makeTempRepo();
  repo = made;
  for (const [path, text] of Object.entries(files)) made.write(path, text);
  made.run(['add', '-A']);
  made.run(['commit', '-q', '-m', 'first']);
  return made;
}

describe('releaseTag (spec 12.11)', () => {
  it('answers null before the first release', () => {
    expect(releaseTag(committed({ 'README.md': 'x\n' }).root)).toBeNull();
  });

  it('answers the highest vX.Y.Z tag', () => {
    const made = committed({ 'README.md': 'x\n' });
    for (const tag of ['v0.0.1', 'v0.0.10', 'v0.0.9', 'v0.1.0-rc.1']) made.run(['tag', tag]);
    expect(releaseTag(made.root)).toBe('v0.0.10');
  });

  it('refuses a clone without tags once a first release is recorded', () => {
    const made = committed({ 'package.json': '{ "version": "0.0.8" }\n' });
    made.write(FIRST_RELEASE_PATH, '{ "version": null }\n');
    expect(releaseTag(made.root)).toBeNull();
    made.write(FIRST_RELEASE_PATH, '{ "version": "0.0.8" }\n');
    expect(releaseTag(made.root)).toBeNull();
    made.write(FIRST_RELEASE_PATH, '{ "version": "0.0.7" }\n');
    expect(() => releaseTag(made.root)).toThrow(/no v\* tag.*0\.0\.7.*git fetch --tags/);
    made.run(['tag', 'v0.0.7']);
    expect(releaseTag(made.root)).toBe('v0.0.7');
  });

  it('refuses an unset record once a commit after the first release is checked out', () => {
    const made = committed({ [FIRST_RELEASE_PATH]: '{ "version": null }\n' });
    made.run(['tag', 'v0.0.7']);
    // The tagged commit's own run, which deploys it, still passes.
    expect(releaseTag(made.root)).toBe('v0.0.7');
    made.run(['commit', '-q', '--allow-empty', '-m', 'second']);
    expect(() => releaseTag(made.root)).toThrow(
      /scripts\/first-release\.json still says null, but v0\.0\.7 .* set "version" to "0\.0\.7"/,
    );
    made.run(['tag', 'v0.0.8']);
    expect(() => releaseTag(made.root)).toThrow(/set "version" to "0\.0\.7"/);
    made.write(FIRST_RELEASE_PATH, '{ "version": "0.0.7" }\n');
    expect(releaseTag(made.root)).toBe('v0.0.8');
  });

  it('leaves the record alone when no release tag is behind the commit', () => {
    const made = committed({ [FIRST_RELEASE_PATH]: '{ "version": null }\n' });
    made.run(['switch', '-q', '-c', 'release']);
    made.run(['commit', '-q', '--allow-empty', '-m', 'released']);
    made.run(['tag', 'v0.0.7']);
    made.run(['switch', '-q', 'main']);
    expect(releaseTag(made.root)).toBe('v0.0.7');
    made.run(['tag', 'v0.1.0-rc.1']);
    made.run(['commit', '-q', '--allow-empty', '-m', 'second']);
    expect(releaseTag(made.root)).toBe('v0.0.7');
  });

  it('finds the record of the first release in this repository', () => {
    const record = JSON.parse(readFileSync(join(repoRoot(), FIRST_RELEASE_PATH), 'utf8')) as {
      version: unknown;
    };
    expect(String(record.version)).toMatch(/^(null|\d+\.\d+\.\d+)$/);
  });

  it('refuses a shallow clone, where a missing tag cannot be told from no release (Review Focus 4)', () => {
    const made = committed({ 'README.md': 'x\n' });
    expect(isShallow(made.root)).toBe(false);
    made.write('.git/shallow', `${made.run(['rev-parse', 'HEAD']).trim()}\n`);
    expect(isShallow(made.root)).toBe(true);
    expect(() => releaseTag(made.root)).toThrow(/shallow/);
  });
});

describe('filesAtRef', () => {
  it('lists the files under a folder at a tag, names with spaces included', () => {
    const made = committed({
      'packages/db/migrations/ledger/0001_a.sql': 'one\n',
      'packages/db/migrations/ledger/notes and more.txt': 'two\n',
      'packages/engine/b.txt': 'three\n',
    });
    made.run(['tag', 'v0.0.1']);
    made.write('packages/db/migrations/ledger/0002_b.sql', 'later\n');
    expect(filesAtRef('v0.0.1', 'packages/db/migrations', made.root)).toEqual([
      'packages/db/migrations/ledger/0001_a.sql',
      'packages/db/migrations/ledger/notes and more.txt',
    ]);
    expect(filesAtRef('v0.0.1', 'packages/db/migrations/receipts', made.root)).toEqual([]);
  });
});

describe('summary', () => {
  it('prints a line and adds it to the job summary when CI names one', () => {
    const made = committed({ 'README.md': 'x\n' });
    const file = join(made.root, 'summary.md');
    vi.stubEnv('GITHUB_STEP_SUMMARY', file);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    summary('no v* tag yet');
    summary('second line');
    expect(readFileSync(file, 'utf8')).toBe('no v* tag yet\nsecond line\n');
    expect(log).toHaveBeenCalledWith('no v* tag yet');
  });
});
