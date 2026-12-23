import { describe, expect, it } from 'vitest';
import { commitProblems, isOwnerEmail } from '../commit-lint.mjs';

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
