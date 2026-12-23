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

describe('titles that would stop the checks on main', () => {
  it.each(['[skip ci]', '[ci skip]', '[no ci]', '[skip actions]', '[actions skip]', '[Skip CI]'])(
    'rejects %s',
    (marker) => {
      const problems = [expect.stringMatching(/makes GitHub skip the checks on main/)];
      expect(titleProblems(`Add shares ${marker}`)).toEqual(problems);
      expect(titleProblems(`Add shares ${marker}`, 'dependabot[bot]')).toEqual(problems);
    },
  );

  it('leaves the words alone without the brackets', () => {
    expect(titleProblems('Skip CI steps for handbook changes')).toEqual([]);
    expect(titleProblems('Explain [skip] in the handbook')).toEqual([]);
  });
});

describe("Dependabot's titles", () => {
  const long = 'Bump @block65/webcrypto-web-push from 2.0.0 to 2.0.1 in the worker-runtime group';

  it('may be longer than 72 characters, and nothing else', () => {
    expect(titleProblems(long, 'dependabot[bot]')).toEqual([]);
    expect(titleProblems(long, 'ana-silva')).toHaveLength(1);
    expect(titleProblems(`build: ${long}.`, 'dependabot[bot]')).toHaveLength(2);
  });
});

describe('titles that hide something', () => {
  const char = String.fromCodePoint;

  it('rejects control, zero-width and direction-changing characters', () => {
    for (const code of [0x07, 0x1b, 0x85, 0xad, 0x200b, 0x200d, 0x202e, 0x2028, 0x2066, 0xfeff]) {
      const hex = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
      expect(titleProblems(`Add${char(code)}shares`), hex).toEqual([
        `the title has the invisible character ${hex}`,
      ]);
    }
    expect(titleProblems(`${char(0xfeff)}Add shares`)).toHaveLength(1);
  });

  it('leaves emoji joiners between emoji alone', () => {
    const joiner = char(0x200d);
    const technician = `${char(0x1f469, 0x1f3fd)}${joiner}${char(0x1f4bb)}`;
    const heart = `${char(0x2764, 0xfe0f)}${joiner}${char(0x1f525)}`;
    expect(titleProblems(`Add ${technician} and ${heart}`)).toEqual([]);
    expect(titleProblems(`Add ${char(0x1f4bb)}${joiner} shares`)).toHaveLength(1);
  });

  it('finds a type prefix with spaces or another colon', () => {
    for (const title of [
      'feat : add shares',
      'feat (sync) ! : add shares',
      `feat${char(0xff1a)} add shares`,
      `feat${char(0xfe55)} add shares`,
      `fix(sync)${char(0x2236)} add shares`,
    ])
      expect(titleProblems(title), title).toEqual([expect.stringMatching(/type prefix/)]);
    expect(titleProblems('Test the sync: faster rounds')).toEqual([]);
  });

  it('rejects a figure dash', () => {
    expect(titleProblems(`Shares ${char(0x2012)} and percentages`)).toEqual([
      'the title has U+2012 FIGURE DASH',
    ]);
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
