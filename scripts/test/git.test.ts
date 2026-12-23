import { readdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listFiles, readAtRef, repoRoot } from '../lib/git.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

let repo: TempRepo | undefined;
afterEach(() => {
  repo?.remove();
  repo = undefined;
});

describe('makeTempRepo', () => {
  it('ignores the GIT_ variables of a git hook that runs the tests', () => {
    const outer = makeTempRepo();
    try {
      const before = readdirSync(outer.root);
      vi.stubEnv('GIT_DIR', join(outer.root, '.git'));
      vi.stubEnv('GIT_WORK_TREE', outer.root);
      vi.stubEnv('GIT_INDEX_FILE', join(outer.root, '.git', 'index'));
      repo = makeTempRepo();
      repo.write('a file.txt', 'a\n');
      repo.run(['add', '.']);
      repo.run(['commit', '-q', '-m', 'chore: inner']);
      expect(repo.run(['rev-parse', '--git-dir']).trim()).toBe('.git');
      expect(readdirSync(join(repo.root, '.git'))).toContain('index');
      expect(readdirSync(outer.root)).toEqual(before);
      expect(readdirSync(join(outer.root, '.git'))).not.toContain('index');
    } finally {
      outer.remove();
    }
  });
});

describe('git helpers in a folder with spaces (Review Focus 1)', () => {
  it('finds the repository root', () => {
    repo = makeTempRepo();
    // On GitHub's Windows runner TEMP is a short 8.3 path; only the native call expands it, as git does.
    expect(realpathSync.native(repoRoot(repo.root))).toBe(realpathSync.native(repo.root));
  });

  it('lists tracked and new files, spaces included, and skips ignored and deleted ones', () => {
    repo = makeTempRepo();
    repo.write('.gitignore', 'ignored.txt\n');
    repo.write('notes with spaces.md', 'a\n');
    repo.write('gone.md', 'b\n');
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'chore: start']);
    repo.write('new file.md', 'c\n');
    repo.write('ignored.txt', 'd\n');
    rmSync(join(repo.root, 'gone.md'));
    expect(listFiles(repo.root).sort()).toEqual([
      '.gitignore',
      'new file.md',
      'notes with spaces.md',
    ]);
  });

  it('reads a file as it is at a commit, or null when it is not there', () => {
    repo = makeTempRepo();
    repo.write('a file.txt', 'first\n');
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'chore: start']);
    repo.write('a file.txt', 'second\n');
    expect(readAtRef('HEAD', 'a file.txt', repo.root)).toBe('first\n');
    expect(readAtRef('HEAD', 'missing.txt', repo.root)).toBeNull();
  });

  it('throws when git fails for any reason but a missing file', () => {
    repo = makeTempRepo();
    repo.write('a file.txt', 'first\n');
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'chore: start']);
    const { root } = repo;
    expect(() => readAtRef('v9.9.9', 'a file.txt', root)).toThrow(/v9\.9\.9/);
  });
});
