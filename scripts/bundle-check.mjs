// The size and the content of the Worker as production gets it: built as a deploy would, and sent
// nowhere. It fails when the bundle is above a budget of size-budgets.json, or holds code that only
// tests or the computer of whoever works on this may have. The app is uploaded with the Worker, so it has to
// be built first.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';
import { buildWorker } from './lib/wrangler.mjs';

/** What production must not hold, by the text that tells it. */
const FORBIDDEN = [
  {
    what: 'the parts that tests put in',
    text: /__TEST_HOOKS__|\btrue \? \{[^{}]*\.\.\.overrides\b/,
  },
  { what: 'the sign-in emulator', text: /__DEV_AUTH_EMULATOR__|127\.0\.0\.1:9099/ },
  { what: 'the project of the sign-in emulator', text: /demo-pitchkin/ },
];

/** @typedef {{ workerUpload: number, workerGzip: number }} Sizes The size of the upload, and after gzip, in bytes. */

/** A size as wrangler prints it, in KiB with two decimals. */
const TOTAL = /^Total Upload: (\d+(?:\.\d+)?) KiB \/ gzip: (\d+(?:\.\d+)?) KiB$/m;

/**
 * Reads the sizes from what wrangler printed.
 *
 * @param {string} printed Its output.
 * @returns {Sizes} The sizes.
 * @throws {Error} When they are not there.
 */
export function sizesOf(printed) {
  const [, upload, gzip] = TOTAL.exec(printed) ?? [];
  if (upload === undefined || gzip === undefined)
    throw new Error('wrangler printed no total size, so there is nothing to check');
  return { workerUpload: Math.ceil(+upload * 1_024), workerGzip: Math.ceil(+gzip * 1_024) };
}

/**
 * Says what is wrong with a bundle.
 *
 * @param {Sizes} sizes Its sizes.
 * @param {Partial<Record<string, unknown>>} budgets The content of size-budgets.json.
 * @param {string} code The code of the bundle.
 * @returns {string[]} Problems.
 */
export function bundleProblems(sizes, budgets, code) {
  const problems = Object.entries(sizes).flatMap(([name, size]) => {
    const most = budgets[name];
    if (typeof most !== 'number' || !Number.isSafeInteger(most) || most <= 0)
      return [`size-budgets.json: ${name} is not a number of bytes`];
    return size > most
      ? [
          `${name} is ${size} bytes, ${size - most} above its budget of ${most} in size-budgets.json`,
        ]
      : [];
  });
  if (code === '') problems.push('the bundle is empty');
  for (const { what, text } of FORBIDDEN)
    if (text.test(code)) problems.push(`the bundle holds ${what}`);
  return problems;
}

/**
 * Says whether the app still has to be built, without which wrangler stops with a message of its own.
 *
 * @param {string} root The repository root.
 * @param {(path: string) => boolean} [exists] Says whether a file is there.
 * @returns {string | null} What to do, or null when it is built.
 */
export function lacksBuild(root, exists = existsSync) {
  return exists(join(root, 'apps', 'web', 'build', 'index.html'))
    ? null
    : 'Run npm run build first.';
}

/**
 * Reads the code of a bundle.
 *
 * @param {string} folder The folder it was written to.
 * @returns {string} The content of every file of code in it.
 */
export function codeIn(folder) {
  const files = readdirSync(folder).filter((name) => /\.[cm]?js$/.test(name));
  return files.map((name) => readFileSync(join(folder, name), 'utf8')).join('\n');
}

/**
 * Builds the Worker of an environment and reads it.
 *
 * @param {string} environment The environment; production has the empty name.
 * @returns {Promise<{ sizes: Sizes, code: string }>} Its sizes and its code.
 */
export async function bundleOf(environment) {
  const folder = mkdtempSync(join(tmpdir(), 'pitchkin-bundle-'));
  try {
    const sizes = sizesOf(await buildWorker(environment, folder));
    return { sizes, code: codeIn(folder) };
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

if (isMain(import.meta.url)) {
  /** @type {string[]} */
  let problems;
  let note = '';
  try {
    const first = lacksBuild(ownRoot());
    if (first !== null) throw new Error(first);
    const { sizes, code } = await bundleOf('');
    const budgets = JSON.parse(readFileSync(join(ownRoot(), 'size-budgets.json'), 'utf8'));
    problems = bundleProblems(sizes, budgets, code);
    note = ` (${sizes.workerUpload} of ${budgets.workerUpload} bytes, gzip ${sizes.workerGzip} of ${budgets.workerGzip})`;
  } catch (error) {
    problems = [error instanceof Error ? error.message : String(error)];
  }
  report('bundle-check', problems, note);
}
