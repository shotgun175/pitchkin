// npm run test:compat -- <tag>: says whether the Worker of a release still works once the migrations of
// today are applied, so that a rollback of the code after a migration is safe. It checks the release out
// into a folder of its own, puts the migrations of this working copy in the place of its own, and runs
// its Worker tests. Two kinds of tests are left out, since a migration that only adds makes them fail and
// breaks nothing: those that compare the release with its own schema, and those that count the rows it
// writes, which a new index makes more. The run says which. The budgets are among them, and they alone
// would see that an index is gone. So it compares the indexes themselves.
//
// Everything it makes is in one new folder under the runner's folder for temporary files, or the
// computer's, and is gone afterwards, also when a step fails.
import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isMain, logLine } from './lib/cli.mjs';
import { git, ownRoot } from './lib/git.mjs';
import { summary } from './lib/release.mjs';
import { migrationFiles, shapeOf } from './lib/sql.mjs';
import { MIGRATION_SETS } from './migration-lint.mjs';

const USAGE = 'Usage: npm run test:compat -- <tag>';
const MIGRATIONS = ['packages', 'db', 'migrations'];
/** Where the Worker's tests are. */
const TESTS = 'apps/worker/test';
/** The tests that hold a release to its own schema, or count what it writes, by a word in their path. */
const BY_PATH = /(?:^|[/-])(?:schema|inventory|snapshot|lint|budgets)(?:[-./]|$)/;
/** The other tests that count the rows it writes, by a word in their name or that of their block. */
const BY_NAME = /\bbudgets?\b/;
/** What the name of a folder of this script starts with, and the file in it that says whose it is. */
const [FOLDER, OWNER] = ['pitchkin-compat-', 'process.txt'];

/**
 * Runs a command and shows what it prints.
 *
 * @typedef {(command: 'npm' | 'node', args: string[], cwd: string) => Promise<number>} RunStep Gives the exit code.
 */

/**
 * Runs npm or Node. npm is started through Node where that is possible, so that no shell reads an
 * argument.
 *
 * @type {RunStep}
 */
export function runStep(command, args, cwd) {
  const npmCli = process.env['npm_execpath'];
  const direct = command === 'node' || npmCli !== undefined;
  const all = command === 'npm' && npmCli !== undefined ? [npmCli, ...args] : args;
  // A git hook sets these, and git would then work in the repository of that hook.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)),
  );
  return new Promise((resolve, reject) => {
    const child = spawn(direct ? process.execPath : command, all, {
      cwd,
      env,
      stdio: ['ignore', 'inherit', 'inherit'],
      shell: !direct && process.platform === 'win32',
    });
    child.once('error', () => reject(new Error(`${command} did not start`)));
    child.once('close', (code) => resolve(code ?? 1));
  });
}

/**
 * Lists the test files of a release's Worker that are left out as a whole.
 *
 * @param {string[]} paths The paths of its files.
 * @returns {string[]} Those that are left out.
 */
export function leftOut(paths) {
  return paths.filter(
    (path) =>
      path.startsWith(`${TESTS}/`) &&
      path.endsWith('.test.ts') &&
      BY_PATH.test(path.slice(TESTS.length)),
  );
}

/**
 * Lists the tests and blocks of a file that are left out by their name.
 *
 * @param {string} text The text of the file.
 * @returns {string[]} Their names, as they are written.
 */
export function leftOutByName(text) {
  const names = /(?:\b(?:it|test|describe)\(|\]\)\()\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  return [...text.matchAll(names)].map(([, , name = '']) => name).filter((n) => BY_NAME.test(n));
}

/**
 * Finds the indexes that the migrations of a release make and those of today do not, or make in another
 * way under the same name.
 *
 * @param {{ name: string, text: string }[]} before The migrations of the release, oldest first.
 * @param {{ name: string, text: string }[]} after Those of today.
 * @returns {{ index: string, contract: string | null }[]} Each with the contract migration that drops it,
 *   or null when none does.
 */
export function lostIndexes(before, after) {
  /**
   * Applies migrations, and says after each what indexes there are, by name.
   *
   * @param {{ name: string, text: string }[]} files
   * @returns {{ name: string, indexes: Map<string, string> }[]}
   */
  const apply = (files) => {
    const db = new DatabaseSync(':memory:');
    try {
      return files.map(({ name, text }) => {
        db.exec(text);
        const rows = db
          .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL")
          .all();
        const all = rows.map(
          (row) => /** @type {const} */ ([String(row['name']), shapeOf(String(row['sql']))]),
        );
        return { name, indexes: new Map(all) };
      });
    } finally {
      db.close();
    }
  };
  const [had, has] = [apply(before).at(-1)?.indexes ?? new Map(), apply(after)];
  return [...had].flatMap(([index, shape]) => {
    if (has.at(-1)?.indexes.get(index) === shape) return [];
    const last = has.findLastIndex(({ indexes }) => indexes.get(index) === shape);
    const next = last === -1 ? '' : (has[last + 1]?.name ?? '');
    return [{ index, contract: next.endsWith('_contract.sql') ? next : null }];
  });
}

/**
 * Takes away the links in a folder of packages, and nothing behind them. On Windows a deletion that goes
 * through such a link would empty the folder it leads to.
 *
 * @param {string} folder A node_modules folder, whether it is there or not.
 * @returns {void}
 */
export function dropLinks(folder) {
  if (!existsSync(folder)) return;
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (lstatSync(path).isSymbolicLink()) {
      if (process.platform === 'win32') rmdirSync(path);
      else unlinkSync(path);
    } else if (name.startsWith('@')) dropLinks(path);
  }
}

/**
 * Has git forget the release, whose folder is gone.
 *
 * @param {string} root The repository root.
 * @param {string} release Where the release was.
 * @returns {void}
 */
function forget(root, release) {
  try {
    git(['worktree', 'remove', '--force', release], root);
  } catch (error) {
    // It never came that far.
    if (!/is not a working tree/.test(String(error))) throw error;
  }
}

/**
 * Takes the release and its folder away. Windows may hold a file of a process that has just ended for a
 * moment, so it tries more than once.
 *
 * @param {string} root The repository root.
 * @param {string} folder The folder that this run made.
 * @returns {Promise<string | null>} What is left, or null.
 */
async function clear(root, folder) {
  const release = join(folder, 'release');
  for (let turn = 0; ; turn += 1) {
    try {
      dropLinks(join(release, 'node_modules'));
      rmSync(release, { recursive: true, force: true });
      forget(root, release);
      // The file that says whose the folder is goes last, so that a later run can still end this.
      rmSync(folder, { recursive: true, force: true });
      return null;
    } catch {
      if (turn === 9) return folder;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}

/**
 * Says whether a process still runs. One that this user may not ask about does.
 *
 * @param {number} pid Its number.
 * @returns {boolean} True when it does.
 */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code !== 'ESRCH';
  }
}

/**
 * Clears up after runs that were killed. A folder counts only when this script made it, a file in it
 * says by which process, and that process is gone.
 *
 * @param {string} root The repository root.
 * @param {string} temp The folder for temporary files.
 * @param {(line: string) => void} say Prints a line.
 * @returns {Promise<void>}
 */
async function clearOld(root, temp, say) {
  const listed = git(['worktree', 'list', '--porcelain'], root)
    .split('\n')
    .flatMap((line) => (line.startsWith('worktree ') ? [dirname(resolve(line.slice(9)))] : []));
  const here = readdirSync(temp).map((name) => join(realpathSync(temp), name));
  for (const folder of new Set([...listed, ...here])) {
    const owner = join(folder, OWNER);
    if (!basename(folder).startsWith(FOLDER) || !existsSync(owner)) continue;
    const pid = Number(readFileSync(owner, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid < 1 || isRunning(pid)) continue;
    const left = await clear(root, folder);
    say(left === null ? `compat: cleared what a stopped run left in ${folder}` : notDeleted(left));
  }
}

/** Says that a folder is still there. @param {string} folder @returns {string} */
const notDeleted = (folder) => `compat: ${folder} could not be deleted; delete it by hand`;

/**
 * Runs the tests of a release on the migrations of today.
 *
 * @param {string} commit The commit of the release.
 * @param {string} name What it is called.
 * @param {string} root The repository root.
 * @param {string} release Where the release goes.
 * @param {RunStep} run Runs a command.
 * @param {(line: string) => void} say Prints a line.
 * @param {() => boolean} isStopped Says whether somebody stopped the run.
 * @returns {Promise<boolean>} Whether they passed.
 */
async function runRelease(commit, name, root, release, run, say, isStopped) {
  git(['worktree', 'add', '--detach', release, commit], root);
  let isWhole = true;
  for (const set of MIGRATION_SETS)
    for (const { index, contract } of lostIndexes(
      migrationFiles(release, set),
      migrationFiles(root, set),
    )) {
      isWhole &&= contract !== null;
      say(
        contract === null
          ? `compat: the migrations of today have no index ${index} as ${name} has it, and no contract migration drops it; the Worker of ${name} would read whole tables`
          : `compat: ${contract} drops the index ${index}, which ${name} has: see that a rollback to it does not read whole tables`,
      );
    }
  if (!isWhole) return false;
  const installed = (await run('npm', ['ci', '--ignore-scripts'], release)) === 0;
  // A step that was stopped may still end well, and the next one would then start.
  if (isStopped()) return false;
  if (!installed) {
    say(`compat: the packages of ${name} could not be installed`);
    return false;
  }
  const migrations = join(release, ...MIGRATIONS);
  rmSync(migrations, { recursive: true, force: true });
  cpSync(join(root, ...MIGRATIONS), migrations, { recursive: true });

  const paths = git(['ls-tree', '-r', '--name-only', '-z', commit, '--', TESTS], root).split('\0');
  const skipped = leftOut(paths);
  say(`compat: left out of ${name}, since a migration that only adds may make them fail:`);
  for (const path of skipped) say(`compat:   ${path}`);
  const others = paths.filter((path) => path.endsWith('.test.ts') && !skipped.includes(path));
  for (const path of others)
    for (const test of leftOutByName(readFileSync(join(release, path), 'utf8')))
      say(`compat:   ${path}: ${logLine(test)}`);
  const args = [
    ...['run', '--project', 'worker', `--testNamePattern=^(?!.*${BY_NAME.source})`],
    ...skipped.map((path) => `--exclude=${path}`),
  ];
  const vitest = join(release, 'node_modules', 'vitest', 'vitest.mjs');
  const passed = (await run('node', [vitest, ...args], release)) === 0;
  if (isStopped()) return false;
  if (passed) return true;
  say(`compat: the Worker of ${name} does not work with the migrations of today`);
  return false;
}

/**
 * Runs the command.
 *
 * @param {string[]} args The arguments of the command.
 * @param {{ root?: string, temp?: string, run?: RunStep, print?: (line: string) => void, terminal?: import('node:events').EventEmitter }} [parts]
 *   What a test puts in the place of the repository, the folder for temporary files, the commands, what is
 *   printed to, and where Ctrl+C comes from.
 * @returns {Promise<number>} The exit code.
 */
export async function main(args, parts = {}) {
  const {
    root = ownRoot(),
    temp = process.env['RUNNER_TEMP'] || tmpdir(),
    run = runStep,
    print = summary,
    terminal = process,
  } = parts;
  const [tag = ''] = args;
  if (args.length !== 1 || !/^[\w./-]+$/.test(tag) || tag.startsWith('-')) {
    print(USAGE);
    return 1;
  }
  /** @type {string} */
  let commit;
  try {
    commit = git(['rev-parse', '--verify', '--quiet', `${tag}^{commit}`], root).trim();
  } catch {
    print(`compat: this clone has no ${tag}; run git fetch --tags and try again`);
    return 1;
  }

  await clearOld(root, temp, print);
  const folder = realpathSync(mkdtempSync(join(temp, FOLDER)));
  writeFileSync(join(folder, OWNER), String(process.pid));
  // Ctrl+C reaches the running step too. This one stays, to clear up when that has ended.
  let stopped = false;
  const stop = () => {
    stopped = true;
    print('compat: stopping');
  };
  for (const signal of ['SIGINT', 'SIGTERM']) terminal.on(signal, stop);
  let passed = false;
  try {
    const release = join(folder, 'release');
    passed = await runRelease(commit, tag, root, release, run, print, () => stopped);
  } catch (error) {
    print(`compat: ${logLine(error instanceof Error ? error.message : String(error))}`);
  }
  const left = await clear(root, folder);
  for (const signal of ['SIGINT', 'SIGTERM']) terminal.off(signal, stop);
  if (left !== null) print(notDeleted(left));
  if (passed && left === null) print(`compat: ok (${tag} on the migrations of today)`);
  return passed && left === null ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
