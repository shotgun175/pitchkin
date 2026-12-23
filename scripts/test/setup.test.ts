import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOOK, setup } from '../setup.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

const SIGNOFF = 'Signed-off-by: Test Person <test.person@example.com>';
let repo: TempRepo | undefined;
afterEach(() => {
  repo?.remove();
  repo = undefined;
});

/** Makes a temp repository holding the real hook and .nvmrc, as a clone does before setup. */
function freshClone(): TempRepo {
  const made = makeTempRepo();
  mkdirSync(join(made.root, '.githooks'), { recursive: true });
  copyFileSync(HOOK, join(made.root, HOOK));
  copyFileSync('.nvmrc', join(made.root, '.nvmrc'));
  return made;
}

/** Makes such a repository and runs setup in it. */
function preparedRepo(): TempRepo {
  const made = freshClone();
  setup(made.root);
  return made;
}

/** The clone's own copy of the hook. */
const installed = (target: TempRepo): string =>
  join(target.root, '.git', 'hooks', 'prepare-commit-msg');

/** The local core.hooksPath, or an empty string when it is not set. */
const hooksPath = (target: TempRepo): string =>
  target.run(['config', '--local', '--default', '', '--get', 'core.hooksPath']).trim();

/** Counts the sign-off lines in the last commit's message. */
function signoffCount(target: TempRepo): number {
  return target
    .run(['log', '-1', '--format=%B'])
    .split('\n')
    .filter((line) => line === SIGNOFF).length;
}

describe('npm run setup and the sign-off hook (T14, Review Focus 1 and 2)', () => {
  it("copies the hook into the clone's own hooks folder", () => {
    repo = preparedRepo();
    expect(readFileSync(installed(repo), 'utf8')).toBe(readFileSync(HOOK, 'utf8'));
    expect(hooksPath(repo)).toBe('');
  });

  it('never runs a hook that a branch adds', () => {
    repo = preparedRepo();
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'chore: start']);
    repo.run(['switch', '-q', '-c', 'stranger']);
    repo.write(
      '.githooks/post-checkout',
      '#!/bin/sh\necho ran > "$(git rev-parse --git-dir)/ran"\n',
    );
    // On disk for Linux and macOS, in the index for Windows, which has no such mode.
    chmodSync(join(repo.root, '.githooks/post-checkout'), 0o755);
    repo.run(['add', '.']);
    repo.run(['update-index', '--chmod=+x', '.githooks/post-checkout']);
    repo.run(['commit', '-q', '-m', 'feat: add a hook']);
    repo.run(['switch', '-q', 'main']);
    repo.run(['switch', '-q', 'stranger']);
    expect(existsSync(join(repo.root, '.git', 'ran'))).toBe(false);
  });

  it('disconnects the tracked folder that an earlier setup connected', () => {
    repo = freshClone();
    repo.run(['config', '--local', 'core.hooksPath', '.githooks']);
    setup(repo.root);
    expect(hooksPath(repo)).toBe('');
  });

  it("leaves a person's own core.hooksPath alone and says the hook does not run", () => {
    repo = freshClone();
    repo.run(['config', '--local', 'core.hooksPath', 'my-hooks']);
    expect(setup(repo.root).join('\n')).toMatch(/core\.hooksPath is my-hooks.*git commit -s/);
    expect(hooksPath(repo)).toBe('my-hooks');
  });

  it.each([
    ['by hand to ./.githooks', '--local', (): string => './.githooks'],
    ['to its absolute path', '--local', (root: string): string => join(root, '.githooks')],
    ['globally to .githooks', '--global', (): string => '.githooks'],
  ])(
    'asks to unset a core.hooksPath set %s, which runs hooks of any branch',
    (_name, scope, path) => {
      repo = freshClone();
      const value = path(repo.root);
      repo.run(['config', scope, 'core.hooksPath', value]);
      const notes = setup(repo.root).join('\n');
      expect(notes).toContain(`core.hooksPath is ${value}, `);
      expect(notes).toMatch(/any hook that a checked-out branch adds/);
      expect(notes).toContain(`git config ${scope} --unset-all core.hooksPath`);
      expect(notes).not.toMatch(/does not run/);
      // It is the person's own setting, so setup leaves it.
      expect(repo.run(['config', scope, '--get', 'core.hooksPath']).trim()).toBe(value);
    },
  );

  it('names the variables when they set core.hooksPath, because git has no command for that', () => {
    repo = freshClone();
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', 'core.hooksPath');
    vi.stubEnv('GIT_CONFIG_VALUE_0', '.githooks');
    const notes = setup(repo.root).join('\n');
    expect(notes).toMatch(
      /any hook that a checked-out branch adds.*unset the GIT_CONFIG_\* variables/i,
    );
    expect(notes).not.toMatch(/git config --/);
  });

  it('changes nothing when it runs again', () => {
    repo = preparedRepo();
    const long = new Date('2020-01-01T00:00:00Z');
    utimesSync(installed(repo), long, long);
    const config = readFileSync(join(repo.root, '.git', 'config'), 'utf8');
    setup(repo.root);
    expect(statSync(installed(repo)).mtime).toEqual(long);
    expect(readFileSync(join(repo.root, '.git', 'config'), 'utf8')).toBe(config);
  });

  it('refreshes an outdated copy of its own hook', () => {
    repo = preparedRepo();
    const old = readFileSync(HOOK, 'utf8').replace(/^set -eu$/m, 'set -u');
    writeFileSync(installed(repo), old);
    setup(repo.root);
    expect(readFileSync(installed(repo), 'utf8')).toBe(readFileSync(HOOK, 'utf8'));
  });

  it("stops at a person's own prepare-commit-msg hook and leaves it as it is", () => {
    repo = freshClone();
    repo.run(['config', '--local', 'core.hooksPath', '.githooks']);
    const own = '#!/bin/sh\necho mine\n';
    mkdirSync(join(repo.root, '.git', 'hooks'), { recursive: true });
    writeFileSync(installed(repo), own);
    const { root } = repo;
    expect(() => setup(root)).toThrow(/not Pitchkin's.*git commit -s/);
    expect(readFileSync(installed(repo), 'utf8')).toBe(own);
    // The tracked folder is disconnected even so.
    expect(hooksPath(repo)).toBe('');
  });

  it('stops at anything there that is not a plain file, such as a link', () => {
    repo = freshClone();
    mkdirSync(installed(repo), { recursive: true });
    const { root } = repo;
    expect(() => setup(root)).toThrow(/not Pitchkin's/);
  });

  it('prints the reason without a stack trace and fails when it stops', () => {
    repo = freshClone();
    mkdirSync(join(repo.root, '.git', 'hooks'), { recursive: true });
    writeFileSync(installed(repo), '#!/bin/sh\n');
    let failure: { status?: number; stderr?: string } = {};
    try {
      execFileSync(process.execPath, [resolve('scripts/setup.mjs')], {
        cwd: repo.root,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (error) {
      failure = error as { status?: number; stderr?: string };
    }
    expect(failure.status).toBe(1);
    expect(failure.stderr).toMatch(/^setup: .*not Pitchkin's/);
    expect(failure.stderr).not.toMatch(/\n\s+at /);
  });

  it('installs one hook for every worktree of a clone', () => {
    repo = freshClone();
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'chore: start']);
    const tree = join(repo.root, '..', 'second tree');
    repo.run(['worktree', 'add', '-q', '-b', 'second', tree]);
    setup(tree);
    expect(readFileSync(installed(repo), 'utf8')).toBe(readFileSync(HOOK, 'utf8'));
  });

  it('signs off a commit made without -s, in a folder with spaces', () => {
    repo = preparedRepo();
    repo.write('a file.txt', 'a\n');
    repo.write('message.txt', 'chore: add a file\n');
    repo.run(['add', 'a file.txt']);
    repo.run(['commit', '-q', '-F', join(repo.root, 'message.txt')]);
    expect(signoffCount(repo)).toBe(1);
  });

  it('never adds a second sign-off to git commit -s', () => {
    repo = preparedRepo();
    repo.write('message.txt', 'chore: an empty commit\n');
    repo.run(['commit', '-q', '--allow-empty', '-s', '-F', join(repo.root, 'message.txt')]);
    expect(signoffCount(repo)).toBe(1);
  });

  it('keeps one sign-off, at the end, when the message holds a --- line', () => {
    repo = preparedRepo();
    repo.write('message.txt', 'chore: a divider\n\nBefore.\n\n---\n\nAfter.\n');
    repo.run(['commit', '-q', '--allow-empty', '-s', '-F', join(repo.root, 'message.txt')]);
    expect(signoffCount(repo)).toBe(1);
    repo.run(['commit', '-q', '--allow-empty', '-F', join(repo.root, 'message.txt')]);
    expect(signoffCount(repo)).toBe(1);
    expect(repo.run(['log', '-1', '--format=%B']).trimEnd().split('\n').at(-1)).toBe(SIGNOFF);
  });

  it('keeps one sign-off when the message file has CRLF endings', () => {
    repo = preparedRepo();
    repo.write('message.txt', 'chore: written on Windows\r\n\r\nA body line.\r\n');
    repo.run(['commit', '-q', '--allow-empty', '-s', '-F', join(repo.root, 'message.txt')]);
    expect(signoffCount(repo)).toBe(1);
  });

  it('notes a Node version other than .nvmrc and an email that is not a noreply address', () => {
    repo = preparedRepo();
    const notes = setup(repo.root, { nodeVersion: '22.17.0' }).join('\n');
    expect(notes).toMatch(/Node 22\.17\.0 is running; this repository uses Node 24/);
    expect(notes).toMatch(/noreply address/);
  });
});
