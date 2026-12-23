import { describe, expect, it } from 'vitest';
import type { Commit } from '../lib/git.mjs';
import { bodyProblems, commitTextProblems, titleProblems } from '../pr-metadata.mjs';

const EM = String.fromCodePoint(0x2014);
const commit = (message: string): Commit => ({
  sha: 'abcdef0123456789abcd',
  authorName: 'Ana Silva',
  authorEmail: 'ana.silva@example.com',
  message,
});

describe('titleProblems (spec 12.8)', () => {
  it('accepts plain-language titles of up to 72 characters', () => {
    expect(titleProblems('Set up the repository')).toEqual([]);
    expect(titleProblems('Bump the worker-runtime group with 3 updates')).toEqual([]);
    expect(titleProblems('A'.repeat(72))).toEqual([]);
  });

  it('rejects type prefixes, trailing periods, dashes and long titles (Review Focus 4)', () => {
    expect(titleProblems('feat: add shares')[0]).toMatch(/type prefix/);
    expect(titleProblems('fix(sync)!: resend')[0]).toMatch(/type prefix/);
    expect(titleProblems('Split a bill by shares.')).toEqual(['the title ends with a period']);
    expect(titleProblems(`Shares ${EM} and percentages`)).toEqual(['the title has U+2014 EM DASH']);
    expect(
      titleProblems(
        'Bump @block65/webcrypto-web-push from 2.0.0 to 2.0.1 in the worker-runtime group',
      )[0],
    ).toMatch(/has 80 characters/);
  });
});

describe('bodyProblems', () => {
  it("rejects attribution, dashes and tool co-authors in a person's pull request", () => {
    expect(
      bodyProblems('Summary\n\nhttps://claude.ai/code/session_123\n', 'ana-silva'),
    ).toHaveLength(1);
    expect(bodyProblems(`Summary ${EM} details`, 'ana-silva')).toEqual([
      'the body has U+2014 EM DASH on line 1',
    ]);
    expect(bodyProblems('Co-authored-by: Copilot <copilot@example.com>', 'ana-silva')).toHaveLength(
      1,
    );
    expect(bodyProblems('Summary\n\nTested at every layer.', 'ana-silva')).toEqual([]);
  });

  it("leaves Dependabot's generated body alone; its upstream text never lands on main", () => {
    expect(bodyProblems(`Release notes ${EM} upstream`, 'dependabot[bot]')).toEqual([]);
  });
});

describe('commitTextProblems', () => {
  it('rejects tool attribution and tool co-authors in commit messages', () => {
    expect(
      commitTextProblems(commit('fix: x\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n')),
    ).toHaveLength(3);
    expect(
      commitTextProblems(commit('fix: x\n\nCo-authored-by: Bo Chen <bo.chen@example.com>\n')),
    ).toEqual([]);
  });
});
