// The repo lint of spec 13.8: line endings, encodings, paths, private folders, secret-shaped
// files, sizes, the hook's mode and the ignore rules.
import { readFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { git, listFiles, repoRoot } from './lib/git.mjs';
import { BINARY_EXTENSIONS, isText } from './lib/text.mjs';

/** Largest file allowed outside packages/testkit/files/, in bytes (spec 12.11). */
const MAX_BYTES = 1_000_000;
const FIXTURE_FOLDER = /^packages\/testkit\/files\//;
const BOM_FIXTURE = /^packages\/testkit\/files\/.+\.bom\.csv$/;
const AGE_SECRET = ['AGE', 'SECRET', 'KEY', ''].join('-');
const PRIVATE_KEY = new RegExp(`${'-'.repeat(5)}BEGIN (?:[A-Z]+ )*PRIVATE KEY${'-'.repeat(5)}`);
const NPM_TOKEN = /(_authToken|_auth\s*=|_password|\bNPM_TOKEN\b|npm_[A-Za-z0-9]{36})/;

/** Paths that must never be tracked, with the reason. */
const FORBIDDEN_PATHS = [
  { pattern: /^docs\//, why: 'the private design folder never enters the repository' },
  { pattern: /(^|\/)\.claude\//, why: 'agent files stay private' },
  { pattern: /(^|\/)\.wrangler\//, why: "Wrangler's local state and logs may hold request bodies" },
  { pattern: /(^|\/)\.dev\.vars(\.[^/]*)?$/, why: 'local secrets stay local' },
  { pattern: /\.(pem|key|age)$/, why: 'key material and encrypted backups stay out' },
  {
    pattern: /(^|\/)\.env(\.[^/]+)?$/,
    why: 'local environment files stay out',
    except: /(^|\/)\.env\.example$/,
  },
  { pattern: /(^|\/)age-identity[^/]*$/, why: 'the age identity stays with the owner' },
];

/** Paths that .gitignore must ignore; Task 2's probe used the same list (spec 13.8). */
export const MUST_IGNORE = [
  '.claude/settings.local.json',
  'apps/web/.claude/notes.md',
  'docs/specs/notes.md',
  '.cursor/rules.md',
  '.copilot/notes.md',
  '.superpowers/notes.md',
  '.playwright-mcp/page.png',
  '.env',
  '.env.local',
  '.dev.vars',
  '.dev.vars.staging',
  'server.pem',
  'server.key',
  'ledger.sql.zst.age',
  'age-identity.txt',
  'key.txt',
  '.wrangler/state/v3/d1/ledger.sqlite',
  '.wrangler/logs/wrangler.log',
  'worker-configuration.d.ts',
  '.local/heads-before.json',
  'backups/ledger.sql',
  'ledger.sql.zst',
  'ledger.sql.gz',
  'export-ledger.sql',
  'backup/ledger.sql',
  'node_modules/vitest/package.json',
  'apps/web/build/index.html',
  'apps/web/.svelte-kit/generated/root.js',
  'packages/engine/dist/index.d.ts',
  'tsconfig.tsbuildinfo',
  'vite.config.ts.timestamp-1700000000000-abc.mjs',
  'coverage/index.html',
  'test-results/results.json',
  'e2e/test-results/trace.zip',
  'playwright-report/index.html',
  'blob-report/report.zip',
  'reports/mutation/mutation.html',
  '.stryker-tmp/sandbox/index.js',
  'apps/web/test/browser/__screenshots__/fail.png',
  'firebase-debug.log',
  'firebase-debug.1.log',
  'ui-debug.log',
  '.firebase/hosting.cache',
  'npm-debug.log',
  'debug.log',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '.idea/workspace.xml',
  'notes.swp',
  '.vscode/settings.json',
  'scratch/try.ts',
];

/** Paths that .gitignore must keep (spec 13.8: tracked files, and never *.sql). */
export const MUST_NOT_IGNORE = [
  'packages/db/migrations/ledger/0001_ledger.sql',
  'packages/db/migrations/receipts/0001_init.sql',
  'packages/db/schema.snapshot.sql',
  'backup/recipients.txt',
  '.env.example',
  '.vscode/extensions.json',
  'apps/web/docs/notes.md',
  'package-lock.json',
  'wrangler.jsonc',
  'apps/web/static/_headers',
  'apps/web/static/.well-known/security.txt',
  'handbook/getting-started.md',
  'assets/icon/pitchkin-icon.svg',
  '.githooks/prepare-commit-msg',
  'packages/testkit/files/import/export.crlf.csv',
];

/**
 * @typedef {object} EolEntry
 * @property {string} index Line endings in the index: lf, crlf, mixed, none, -text, or empty when untracked.
 * @property {string} worktree Line endings in the working tree, same values.
 * @property {string} attr The text attributes, such as "text=auto eol=lf" or "-text".
 * @property {string} path The file's path.
 */

/**
 * Parses the output of `git ls-files --eol -z`.
 *
 * @param {string} output NUL-separated records.
 * @returns {EolEntry[]} One entry per file.
 */
export function parseEol(output) {
  return output
    .split('\0')
    .filter((record) => record !== '')
    .flatMap((record) => {
      const match = /^i\/(\S*)\s+w\/(\S*)\s+attr\/(.*?)\t(.+)$/s.exec(record);
      if (!match) return [];
      return [
        {
          index: match[1] ?? '',
          worktree: match[2] ?? '',
          attr: (match[3] ?? '').trim(),
          path: match[4] ?? '',
        },
      ];
    });
}

/**
 * Fails text files with CRLF or mixed endings in the index or the working tree.
 *
 * @param {EolEntry[]} entries Parsed `git ls-files --eol` entries.
 * @returns {string[]} Problems.
 */
export function eolProblems(entries) {
  const bad = new Set(['crlf', 'mixed']);
  return entries
    .filter(
      (entry) =>
        !entry.attr.includes('-text') &&
        !entry.attr.includes('eol=crlf') &&
        (bad.has(entry.index) || bad.has(entry.worktree)),
    )
    .map(
      (entry) =>
        `${entry.path}: CRLF line endings (index ${entry.index || 'none'}, working tree ${entry.worktree || 'none'}); save it with LF`,
    );
}

/**
 * Fails paths that differ only by case, which break on Windows and macOS.
 *
 * @param {string[]} paths Repository paths.
 * @returns {string[]} One problem per clash.
 */
export function caseClashProblems(paths) {
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const path of paths) {
    const key = path.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), path]);
  }
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => `${group.sort().join(' and ')} differ only by case`);
}

/**
 * Fails paths longer than 200 characters.
 *
 * @param {string[]} paths Repository paths.
 * @returns {string[]} Problems.
 */
export function pathLengthProblems(paths) {
  return paths
    .filter((path) => path.length > 200)
    .map((path) => `${path}: ${path.length} characters; keep paths at 200 or fewer`);
}

/**
 * Fails private folders and secret-shaped files.
 *
 * @param {string[]} paths Repository paths.
 * @returns {string[]} Problems, each starting with the path.
 */
export function forbiddenPathProblems(paths) {
  /** @type {string[]} */
  const problems = [];
  for (const path of paths) {
    const rule = FORBIDDEN_PATHS.find(
      (candidate) => candidate.pattern.test(path) && !candidate.except?.test(path),
    );
    if (rule) problems.push(`${path}: never tracked (${rule.why})`);
  }
  return problems;
}

/**
 * Fails files over 1 MB outside the fixture folder.
 *
 * @param {{ path: string, size: number }[]} files Paths with sizes in bytes.
 * @returns {string[]} Problems.
 */
export function sizeProblems(files) {
  return files
    .filter((file) => file.size > MAX_BYTES && !FIXTURE_FOLDER.test(file.path))
    .map(
      (file) =>
        `${file.path}: ${file.size} bytes; files over ${MAX_BYTES} bytes live only under packages/testkit/files/`,
    );
}

/**
 * Fails UTF-16, undeclared binary content and byte order marks (Windows PowerShell 5.1 writes both).
 *
 * @param {string} path The file's path.
 * @param {Uint8Array} bytes The file's content.
 * @returns {string[]} Problems.
 */
export function encodingProblems(path, bytes) {
  if (BINARY_EXTENSIONS.has(extname(path).toLowerCase())) return [];
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    return [`${path}: UTF-16 text; save it as UTF-8 without a byte order mark`];
  }
  if (bytes.subarray(0, 8000).includes(0)) {
    return [
      `${path}: binary content in a file not declared binary; save it as UTF-8 text, or add its extension to .gitattributes and BINARY_EXTENSIONS in scripts/lib/text.mjs`,
    ];
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && !BOM_FIXTURE.test(path)) {
    return [`${path}: UTF-8 byte order mark; save it without one`];
  }
  return [];
}

/**
 * Fails private keys and age identities in text.
 *
 * @param {string} path The file's path.
 * @param {string} text The file's text.
 * @returns {string[]} Problems.
 */
export function secretContentProblems(path, text) {
  /** @type {string[]} */
  const problems = [];
  if (PRIVATE_KEY.test(text))
    problems.push(`${path}: holds a private key; generate test keys at run time`);
  if (text.includes(AGE_SECRET))
    problems.push(`${path}: holds an age identity; it stays in the owner's password manager`);
  return problems;
}

/**
 * Fails an .npmrc that holds a token.
 *
 * @param {string} path The file's path.
 * @param {string} text The file's text.
 * @returns {string[]} Problems.
 */
export function npmrcProblems(path, text) {
  return basename(path) === '.npmrc' && NPM_TOKEN.test(text)
    ? [`${path}: holds a registry token; .npmrc never carries one`]
    : [];
}

/**
 * Requires every tracked hook under .githooks to be executable.
 *
 * @param {string} stageOutput Output of `git ls-files -s -z -- .githooks`.
 * @returns {string[]} Problems.
 */
export function hookModeProblems(stageOutput) {
  return stageOutput
    .split('\0')
    .filter((record) => record !== '')
    .flatMap((record) => {
      const [info = '', path = ''] = record.split('\t');
      const mode = info.split(' ')[0] ?? '';
      return mode === '100755'
        ? []
        : [`${path}: mode ${mode}; run git update-index --chmod=+x "${path}"`];
    });
}

/**
 * Returns which of the given paths the repository's ignore rules ignore, judged by the rules alone;
 * the person's global excludes file is left out, so it cannot hide drift in .gitignore.
 *
 * @param {string} root The repository root.
 * @param {string[]} paths Paths to probe.
 * @returns {Set<string>} The ignored ones.
 */
function ignoredAmong(root, paths) {
  try {
    const output = git(
      ['-c', 'core.excludesFile=', 'check-ignore', '--no-index', '-z', '--stdin'],
      root,
      {
        input: `${paths.join('\0')}\0`,
      },
    );
    return new Set(output.split('\0').filter((path) => path !== ''));
  } catch (error) {
    // git check-ignore exits 1 when none of the paths is ignored.
    if (typeof error === 'object' && error !== null && 'status' in error && error.status === 1)
      return new Set();
    throw error;
  }
}

/**
 * Checks the ignore rules against MUST_IGNORE and MUST_NOT_IGNORE.
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function ignoreProblems(root) {
  const ignored = ignoredAmong(root, MUST_IGNORE);
  const kept = ignoredAmong(root, MUST_NOT_IGNORE);
  return [
    ...MUST_IGNORE.filter((path) => !ignored.has(path)).map(
      (path) => `.gitignore: ${path} must be ignored (spec 13.8)`,
    ),
    ...MUST_NOT_IGNORE.filter((path) => kept.has(path)).map(
      (path) => `.gitignore: ${path} must not be ignored (spec 13.8)`,
    ),
  ];
}

/**
 * Runs every repo-lint rule over tracked and new files.
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function repoProblems(root) {
  const paths = listFiles(root);
  const eol = git(['ls-files', '--eol', '-z', '--cached', '--others', '--exclude-standard'], root);
  const problems = [
    ...eolProblems(parseEol(eol)),
    ...caseClashProblems(paths),
    ...pathLengthProblems(paths),
    ...forbiddenPathProblems(paths),
    ...hookModeProblems(git(['ls-files', '-s', '-z', '--', '.githooks'], root)),
    ...ignoreProblems(root),
  ];
  for (const path of paths) {
    const bytes = readFileSync(join(root, path));
    problems.push(
      ...sizeProblems([{ path, size: bytes.length }]),
      ...encodingProblems(path, bytes),
    );
    if (isText(path, bytes)) {
      const text = bytes.toString('utf8');
      problems.push(...secretContentProblems(path, text), ...npmrcProblems(path, text));
    }
  }
  return problems;
}

if (isMain(import.meta.url)) {
  report('repo-lint', repoProblems(repoRoot()));
}
