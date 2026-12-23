import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../lib/git.mjs';
import {
  caseClashProblems,
  coverageGapProblems,
  encodingProblems,
  eolProblems,
  forbiddenPathProblems,
  hookModeProblems,
  ignoreProblems,
  npmrcProblems,
  parseEol,
  pathLengthProblems,
  repoProblems,
  secretContentProblems,
  sizeProblems,
} from '../repo-lint.mjs';
import { makeTempRepo } from './helpers/temp-repo';

const DASHES = '-'.repeat(5);

describe('line endings (Review Focus 2)', () => {
  it('fails CRLF in the index or the working tree, except -text fixtures', () => {
    const output = [
      'i/lf    w/lf    attr/text=auto eol=lf\tREADME.md',
      'i/crlf  w/crlf  attr/text=auto eol=lf\twindows file.md',
      'i/lf    w/crlf  attr/text=auto eol=lf\tsaved on windows.ts',
      'i/      w/mixed attr/text=auto eol=lf\tnew.md',
      'i/crlf  w/crlf  attr/-text\tpackages/testkit/files/import/export.crlf.csv',
      'i/lf    w/crlf  attr/text eol=crlf\ttools/helper.ps1',
    ].join('\0');
    expect(eolProblems(parseEol(`${output}\0`))).toEqual([
      'windows file.md: CRLF line endings (index crlf, working tree crlf); save it with LF',
      'saved on windows.ts: CRLF line endings (index lf, working tree crlf); save it with LF',
      'new.md: CRLF line endings (index none, working tree mixed); save it with LF',
    ]);
  });
});

describe('encodings (Review Focus 2)', () => {
  it('fails UTF-16, stray NUL bytes and byte order marks outside BOM fixtures', () => {
    expect(encodingProblems('notes.md', new Uint8Array([0xff, 0xfe, 0x41, 0x00]))[0]).toMatch(
      /UTF-16/,
    );
    expect(encodingProblems('data.json', new Uint8Array([0x7b, 0x00, 0x7d]))[0]).toMatch(
      /binary content/,
    );
    expect(encodingProblems('.nvmrc', new Uint8Array([0xef, 0xbb, 0xbf, 0x32, 0x34]))[0]).toMatch(
      /byte order mark/,
    );
    expect(
      encodingProblems(
        'packages/testkit/files/import/export.bom.csv',
        new Uint8Array([0xef, 0xbb, 0xbf, 0x61]),
      ),
    ).toEqual([]);
    expect(encodingProblems('logo.png', new Uint8Array([0x89, 0x00]))).toEqual([]);
    expect(encodingProblems('ok.md', new TextEncoder().encode('fine\n'))).toEqual([]);
  });
});

describe('paths', () => {
  it('fails paths that differ only by case', () => {
    expect(caseClashProblems(['README.md', 'readme.md', 'src/a.ts'])).toEqual([
      'README.md and readme.md differ only by case',
    ]);
  });

  it('fails paths longer than 200 characters', () => {
    const atLimit = `${'a'.repeat(197)}.md`;
    const tooLong = `${'a'.repeat(198)}.md`;
    expect(pathLengthProblems([atLimit, 'short.md'])).toEqual([]);
    expect(pathLengthProblems([tooLong])).toEqual([
      `${tooLong}: 201 characters; keep paths at 200 or fewer`,
    ]);
  });

  it('fails private folders and secret-shaped files', () => {
    const paths = [
      'docs/specs/notes.md',
      'apps/docs/notes.md',
      'apps/web/.claude/settings.json',
      '.wrangler/state/v3/d1/x.sqlite',
      '.dev.vars',
      'certs/server.key',
      'ledger.sql.zst.age',
      '.env',
      '.env.example',
      'age-identity.txt',
    ];
    expect(forbiddenPathProblems(paths).map((problem) => problem.split(':')[0])).toEqual([
      'docs/specs/notes.md',
      'apps/web/.claude/settings.json',
      '.wrangler/state/v3/d1/x.sqlite',
      '.dev.vars',
      'certs/server.key',
      'ledger.sql.zst.age',
      '.env',
      'age-identity.txt',
    ]);
  });

  it('fails files over 1 MB outside packages/testkit/files', () => {
    expect(
      sizeProblems([
        { path: 'big.json', size: 1_000_001 },
        { path: 'packages/testkit/files/receipts/big.pdf', size: 2_000_000 },
        { path: 'small.md', size: 10 },
      ]),
    ).toEqual([
      'big.json: 1000001 bytes; files over 1000000 bytes live only under packages/testkit/files/',
    ]);
  });
});

describe('secrets', () => {
  it('fails private keys and age identities in any text file', () => {
    const pem = `${DASHES}BEGIN RSA PRIVATE KEY${DASHES}\nabc\n`;
    const age = `${['AGE', 'SECRET', 'KEY', 'PQ', ''].join('-')}1QQQQ\n`;
    expect(secretContentProblems('fixture.txt', pem)).toHaveLength(1);
    expect(secretContentProblems('notes.txt', age)).toEqual([
      'notes.txt: holds an age identity; it never enters the repository',
    ]);
    expect(secretContentProblems('public.txt', 'age1recipientonly\n')).toEqual([]);
  });

  it('fails an .npmrc that holds a token', () => {
    expect(npmrcProblems('.npmrc', '//registry.npmjs.org/:_authToken=abc\n')).toHaveLength(1);
    expect(
      npmrcProblems(
        '.npmrc',
        'ignore-scripts=true\nsave-exact=true\nengine-strict=true\nfund=false\n',
      ),
    ).toEqual([]);
    expect(npmrcProblems('notes.md', '_authToken')).toEqual([]);
  });
});

describe('hook mode', () => {
  it('requires every tracked hook to be executable', () => {
    expect(
      hookModeProblems(
        '100644 0123456789abcdef0123456789abcdef01234567 0\t.githooks/prepare-commit-msg\0',
      ),
    ).toEqual([
      '.githooks/prepare-commit-msg: mode 100644; run git update-index --chmod=+x ".githooks/prepare-commit-msg"',
    ]);
    expect(
      hookModeProblems(
        '100755 0123456789abcdef0123456789abcdef01234567 0\t.githooks/prepare-commit-msg\0',
      ),
    ).toEqual([]);
  });
});

describe('ignore rules', () => {
  it('ignores what spec 13.8 lists and nothing it keeps', () => {
    expect(ignoreProblems(repoRoot())).toEqual([]);
  });
});

const NPMRC = 'ignore-scripts=true\nsave-exact=true\nengine-strict=true\nfund=false\n';

/** The .gitignore groups whose names must never be tracked either. */
const PRIVATE_GROUPS = [
  '# Private and tool folders',
  '# Secrets and local config',
  '# Wrangler and local state',
  '# Local script output',
];

/** The rules of one .gitignore group: from its comment to the next blank line. */
function groupRules(text: string, heading: string): string[] {
  const block = text.split('\n\n').find((part) => part.startsWith(heading)) ?? '';
  return block.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
}

/** Paths a .gitignore rule covers: one at the root, and one deeper when the rule is not anchored. */
function samples(rule: string): string[] {
  const anchored = rule.slice(0, -1).includes('/');
  const bare = rule.replace(/^\//, '').replace(/\*/g, 'x');
  const path = bare.endsWith('/') ? `${bare}file.txt` : bare;
  return anchored ? [path] : [path, `apps/web/${path}`];
}

describe('forbidden paths keep in step with .gitignore', () => {
  const text = readFileSync('.gitignore', 'utf8');

  it.each(PRIVATE_GROUPS)('%s', (heading) => {
    const rules = groupRules(text, heading);
    expect(rules.length).toBeGreaterThan(0);
    const kept = rules.filter((rule) => rule.startsWith('!')).map((rule) => rule.slice(1));
    expect(forbiddenPathProblems(kept)).toEqual([]);
    const tracked = rules.filter((rule) => !rule.startsWith('!')).flatMap(samples);
    const missed = tracked.filter((path) => forbiddenPathProblems([path]).length === 0);
    expect(missed).toEqual([]);
  });

  it('ignores case', () => {
    const paths = ['server.PEM', 'Docs/notes.md', '.Claude/a.md', 'KEY.TXT', 'Ledger.SQL.GZ'];
    expect(forbiddenPathProblems(paths)).toHaveLength(paths.length);
  });
});

describe('more secrets', () => {
  it('fails a PGP private key block', () => {
    const block = `${DASHES}BEGIN PGP PRIVATE KEY BLOCK${DASHES}\nabc\n`;
    expect(secretContentProblems('key.asc', block)).toHaveLength(1);
  });

  it('allows one .npmrc, at the root, with exactly its four lines', () => {
    expect(npmrcProblems('.npmrc', NPMRC)).toEqual([]);
    expect(npmrcProblems('.npmrc', `${NPMRC}offline=true\n`)[0]).toMatch(/exactly/);
    expect(npmrcProblems('.npmrc', NPMRC.replace('ignore-scripts=true\n', ''))).toHaveLength(1);
    expect(npmrcProblems('apps/web/.npmrc', NPMRC)[0]).toMatch(/only the root/);
    expect(npmrcProblems('apps/web/.NPMRC', NPMRC)).toHaveLength(1);
  });

  it('requires the root .npmrc to exist', () => {
    const repo = makeTempRepo();
    try {
      repo.write('a.md', 'a\n');
      expect(repoProblems(repo.root)).toContainEqual(expect.stringMatching(/^\.npmrc: missing/));
    } finally {
      repo.remove();
    }
  });
});

describe('the sources behind the coverage gate (spec 12.3)', () => {
  const FOLDERS = ['packages/engine/src/', 'packages/db/src/'];

  it.each([
    '/* v8 ignore start */',
    '/* v8 ignore next 3 */',
    '// c8 ignore next',
    '/* istanbul ignore else */',
    '/* node:coverage ignore next */',
    '/*\n  v8\n  ignore file */',
  ])('hold no comment that leaves code out: %s', (comment) => {
    for (const folder of FOLDERS)
      expect(coverageGapProblems(`${folder}money/x.ts`, `${comment}\nexport {};\n`)).toEqual([
        expect.stringMatching(/x\.ts: .*ignore.*test the code instead/),
      ]);
    expect(coverageGapProblems('scripts/test/x.test.ts', comment)).toEqual([]);
  });

  it('end in .ts, the only ending the gate, the lint and the type check all read', () => {
    for (const folder of FOLDERS) {
      for (const name of ['x.mts', 'x.cts', 'x.js', 'money/x.mjs', 'x.tsx', 'x.json'])
        expect(coverageGapProblems(folder + name, ''), name).toEqual([
          expect.stringMatching(/only \.ts files/),
        ]);
      expect(coverageGapProblems(`${folder}money/x.ts`, 'export const ignore = 1;\n')).toEqual([]);
    }
    expect(coverageGapProblems('packages/engine/test/x.json', '{}')).toEqual([]);
  });

  it('hold no file named like a test, which the report leaves out and no project runs', () => {
    for (const folder of FOLDERS) {
      for (const name of ['money/round.test.ts', 'round.spec.ts', 'money/Round.Test.ts'])
        expect(coverageGapProblems(folder + name, ''), name).toEqual([
          expect.stringMatching(/named like a test/),
        ]);
      for (const name of ['test.ts', 'money/latest.ts', 'spec.test-data.ts'])
        expect(coverageGapProblems(folder + name, ''), name).toEqual([]);
    }
    expect(coverageGapProblems('packages/engine/test/unit/round.test.ts', '')).toEqual([]);
  });

  it('are checked by the whole lint', () => {
    const repo = makeTempRepo();
    try {
      repo.write('packages/engine/src/x.mts', '/* v8 ignore start */\n');
      expect(
        repoProblems(repo.root).filter((problem) => problem.startsWith('packages/engine/src/')),
      ).toHaveLength(2);
    } finally {
      repo.remove();
    }
  });
});

describe('invalid UTF-8', () => {
  it('fails a Windows-1252 dash', () => {
    expect(encodingProblems('notes.md', new Uint8Array([0x61, 0x97, 0x62]))[0]).toMatch(
      /not valid UTF-8/,
    );
  });
});

describe('ignore rules come from the root .gitignore alone', () => {
  it('is not masked by .git/info/exclude or a nested .gitignore', () => {
    const rules = readFileSync('.gitignore', 'utf8')
      .split('\n')
      .filter((line) => line !== '.claude/' && line !== '.superpowers/')
      .join('\n');
    const repo = makeTempRepo();
    try {
      repo.write('.gitignore', rules);
      repo.write('.git/info/exclude', '.claude/\n');
      repo.write('.superpowers/.gitignore', '*\n');
      expect(ignoreProblems(repo.root)).toEqual([
        '.gitignore: .claude/settings.local.json must be ignored',
        '.gitignore: apps/web/.claude/notes.md must be ignored',
        '.gitignore: .superpowers/notes.md must be ignored',
      ]);
    } finally {
      repo.remove();
    }
  });

  it('accepts the real rules when a nested .gitignore repeats one', () => {
    const repo = makeTempRepo();
    try {
      repo.write('.gitignore', readFileSync('.gitignore', 'utf8'));
      // What a SvelteKit scaffold adds, in a folder the root rules do not ignore.
      repo.write('apps/web/.gitignore', '/build\n.svelte-kit\nnode_modules\n');
      expect(ignoreProblems(repo.root)).toEqual([]);
    } finally {
      repo.remove();
    }
  });

  it('still fails a nested .gitignore that hides a kept file', () => {
    const repo = makeTempRepo();
    try {
      repo.write('.gitignore', readFileSync('.gitignore', 'utf8'));
      repo.write('handbook/.gitignore', '*.md\n');
      expect(ignoreProblems(repo.root)).toEqual([
        '.gitignore: handbook/getting-started.md must not be ignored',
      ]);
    } finally {
      repo.remove();
    }
  });
});
