import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FIRST_RELEASE_PATH, lastReleaseTag } from '../lib/release.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

describe('lastReleaseTag', () => {
  it('returns null before the first release (Review Focus 3)', () => {
    expect(lastReleaseTag([])).toBeNull();
    expect(lastReleaseTag(['', 'latest'])).toBeNull();
  });

  it('returns the highest vX.Y.Z and ignores other tags', () => {
    expect(lastReleaseTag(['v0.0.9', 'v0.0.10', 'v0.1.0-rc.1', 'latest', 'v0.0.2'])).toBe(
      'v0.0.10',
    );
  });
});

describe('the command, which the compat job runs', () => {
  let repo: TempRepo | null = null;

  afterEach(() => {
    repo?.remove();
    repo = null;
  });

  /** Runs the command in a repository at version 0.0.8 whose first release is recorded as given. */
  function runAt(first: string | null, tag: string | null, shallow = false) {
    const made = makeTempRepo();
    repo = made;
    made.write('package.json', '{ "version": "0.0.8" }\n');
    made.write(FIRST_RELEASE_PATH, `${JSON.stringify({ version: first })}\n`);
    made.run(['add', '-A']);
    made.run(['commit', '-q', '-m', 'first']);
    if (tag !== null) made.run(['tag', tag]);
    if (shallow) made.write('.git/shallow', `${made.run(['rev-parse', 'HEAD']).trim()}\n`);
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [resolve('scripts/last-release-tag.mjs')],
      { cwd: made.root, encoding: 'utf8' },
    );
    return { status, stdout, stderr };
  }

  it('prints the tag, or nothing before the first release', () => {
    expect(runAt(null, null)).toEqual({ status: 0, stdout: '', stderr: '' });
    repo?.remove();
    expect(runAt('0.0.7', 'v0.0.7')).toEqual({ status: 0, stdout: 'v0.0.7\n', stderr: '' });
  });

  it('fails instead of printing nothing when a released tag is missing or the clone is shallow', () => {
    const missing = runAt('0.0.7', null);
    expect(missing).toMatchObject({ status: 1, stdout: '' });
    expect(missing.stderr).toMatch(/^last-release-tag: this clone has no v\* tag/);
    repo?.remove();
    const shallow = runAt(null, null, true);
    expect(shallow).toMatchObject({ status: 1, stdout: '' });
    expect(shallow.stderr).toMatch(/^last-release-tag: this clone is shallow/);
  });
});
