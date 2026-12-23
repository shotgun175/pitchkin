import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { commitProblems, isOwnerEmail } from '../commit-lint.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

let repo: TempRepo | undefined;
afterEach(() => {
  repo?.remove();
  repo = undefined;
});

const EM = String.fromCodePoint(0x2014);

describe('commitProblems (Conventional Commits 1.0.0, spec 13.4)', () => {
  it('accepts typed subjects, scopes and breaking marks', () => {
    expect(commitProblems('feat(engine): round once per seat\n\nThe body.\n')).toEqual([]);
    expect(commitProblems('feat(api)!: drop the old sync shape\n')).toEqual([]);
    expect(commitProblems('chore: add line-ending, editor and ignore rules\n')).toEqual([]);
  });

  it('rejects unknown types, a missing space and a body without its blank line', () => {
    expect(commitProblems('feature: add shares\n')[0]).toMatch(/type "feature"/);
    expect(commitProblems('fix:no space\n')[0]).toMatch(/is not "type\(scope\): description"/);
    expect(commitProblems('fix: x\nbody right away\n')).toEqual([
      'leave one blank line between the subject and the body',
    ]);
  });

  it('rejects dashes and tool attribution', () => {
    expect(commitProblems(`fix: a ${EM} b\n`)).toEqual(['line 1: U+2014 EM DASH']);
    expect(
      commitProblems('fix: x\n\nGenerated with [Claude Code](https://claude.com)\n'),
    ).toHaveLength(1);
  });
});

describe('isOwnerEmail', () => {
  it("recognizes the owner's GitHub noreply addresses only", () => {
    expect(isOwnerEmail('12345678+Owner@users.noreply.github.com', 'owner')).toBe(true);
    expect(isOwnerEmail('owner@users.noreply.github.com', 'Owner')).toBe(true);
    expect(isOwnerEmail('12345678+other@users.noreply.github.com', 'owner')).toBe(false);
    expect(isOwnerEmail('owner@example.com', 'owner')).toBe(false);
  });
});

describe('the log of a crafted commit', () => {
  it.each(['commit-lint.mjs', 'pr-metadata.mjs', 'dco-check.mjs'])(
    'holds no workflow command that %s did not write',
    (script) => {
      repo = makeTempRepo();
      repo.run(['commit', '-q', '--allow-empty', '-m', 'chore: base']);
      repo.run(['switch', '-q', '-c', 'feature']);
      const crafted = 'x ##[error]100%0A::forged\n\nCo-authored-by\n::error title=Forged::claude\n';
      repo.run(['commit', '-q', '--allow-empty', '--cleanup=verbatim', '-m', crafted]);
      /** Runs the check with the commit's author as the owner or as a contributor. */
      const linesFor = (owner: string): string[] => {
        const { stdout, stderr } = spawnSync(process.execPath, [resolve('scripts', script)], {
          cwd: repo?.root,
          encoding: 'utf8',
          env: {
            ...process.env,
            BASE_SHA: 'main',
            HEAD_SHA: 'feature',
            REPO_OWNER: owner,
            PR_AUTHOR: 'ana-silva',
            PR_TITLE: 'Co-authored-by\n::error::claude',
            PR_BODY: crafted,
          },
        });
        return `${stdout}${stderr}`.split(/\r?\n/).filter((line) => line !== '');
      };
      repo.run(['config', 'user.email', 'owner@users.noreply.github.com']);
      repo.run([
        'commit',
        '-q',
        '--amend',
        '--reset-author',
        '--allow-empty',
        '--no-edit',
        '--cleanup=verbatim',
      ]);
      for (const owner of ['owner', 'someone-else']) {
        const lines = linesFor(owner);
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) {
          expect(line).not.toMatch(/^\s*::(?!warning title=commit-lint \(advisory\)::)/);
          expect(line).not.toContain('##[');
          // GitHub turns %0A in a command's text back into a line break.
          if (line.startsWith('::')) expect(line).not.toContain('%0A');
        }
      }
    },
  );
});
