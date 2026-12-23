import { realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listFiles, readAtRef, repoRoot } from '../lib/git.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

let repo: TempRepo | undefined;
afterEach(() => {
  repo?.remove();
  repo = undefined;
});

describe('git helpers in a folder with spaces (Review Focus 1)', () => {
  it('finds the repository root', () => {
    repo = makeTempRepo();
    expect(realpathSync(repoRoot(repo.root))).toBe(realpathSync(repo.root));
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
});
