import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HOOK, setup } from '../setup.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

const SIGNOFF = 'Signed-off-by: Test Person <test.person@example.com>';
let repo: TempRepo | undefined;
afterEach(() => {
  repo?.remove();
  repo = undefined;
});

/** Makes a temp repository holding the real hook and .nvmrc, then runs setup in it. */
function preparedRepo(): TempRepo {
  const made = makeTempRepo();
  mkdirSync(join(made.root, '.githooks'), { recursive: true });
  copyFileSync(HOOK, join(made.root, HOOK));
  copyFileSync('.nvmrc', join(made.root, '.nvmrc'));
  setup(made.root);
  return made;
}

/** Counts the sign-off lines in the last commit's message. */
function signoffCount(target: TempRepo): number {
  return target
    .run(['log', '-1', '--format=%B'])
    .split('\n')
    .filter((line) => line === SIGNOFF).length;
}

describe('npm run setup and the sign-off hook (T14, Review Focus 1 and 2)', () => {
  it('points core.hooksPath at .githooks', () => {
    repo = preparedRepo();
    expect(repo.run(['config', '--local', 'core.hooksPath']).trim()).toBe('.githooks');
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
