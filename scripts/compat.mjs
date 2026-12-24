// npm run test:compat -- <tag>: says whether the Worker of a release still works once the migrations of
// today are applied, so that a rollback of the code after a migration is safe. It checks the release out
// into a folder of its own, puts the migrations of this working copy in the place of its own, and runs
// its Worker tests. The tests that compare the release with its own schema are left out, since a new
// column makes them fail and breaks nothing.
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
  realpathSync,
  rmdirSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMain, logLine } from './lib/cli.mjs';
import { git, ownRoot } from './lib/git.mjs';
import { summary } from './lib/release.mjs';

const USAGE = 'Usage: npm run test:compat -- <tag>';
const MIGRATIONS = ['packages', 'db', 'migrations'];
/** Where the Worker's tests are. */
const TESTS = 'apps/worker/test';
/** The tests that hold a release to its own schema, by a word in their path. */
const OWN_SCHEMA = /(?:^|[/-])(?:schema|inventory|snapshot|lint)(?:[-./]|$)/;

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
function runStep(command, args, cwd) {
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
 * Lists the Worker tests of a release that hold it to its own schema.
 *
 * @param {string[]} paths The paths of its files.
 * @returns {string[]} Those that are left out.
 */
export function leftOut(paths) {
  return paths.filter(
    (path) =>
      path.startsWith(`${TESTS}/`) &&
      path.endsWith('.test.ts') &&
      OWN_SCHEMA.test(path.slice(TESTS.length)),
  );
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
      rmSync(folder, { recursive: true, force: true });
      forget(root, release);
      return null;
    } catch {
      if (turn === 9) return folder;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}

/**
 * Runs the tests of a release on the migrations of today.
 *
 * @param {string} commit The commit of the release.
 * @param {string} name What it is called.
 * @param {string} root The repository root.
 * @param {string} release Where the release goes.
 * @param {RunStep} run Runs a command.
 * @param {(line: string) => void} say Prints a line.
 * @returns {Promise<boolean>} Whether they passed.
 */
async function runRelease(commit, name, root, release, run, say) {
  git(['worktree', 'add', '--detach', release, commit], root);
  if ((await run('npm', ['ci', '--ignore-scripts'], release)) !== 0) {
    say(`compat: the packages of ${name} could not be installed`);
    return false;
  }
  const migrations = join(release, ...MIGRATIONS);
  rmSync(migrations, { recursive: true, force: true });
  cpSync(join(root, ...MIGRATIONS), migrations, { recursive: true });

  const paths = git(['ls-tree', '-r', '--name-only', '-z', commit, '--', TESTS], root).split('\0');
  const skipped = leftOut(paths);
  say(
    skipped.length === 0
      ? `compat: no test of ${name} is left out`
      : `compat: left out of ${name}, since they hold it to its own schema: ${skipped.join(', ')}`,
  );
  const args = ['run', '--project', 'worker', ...skipped.map((path) => `--exclude=${path}`)];
  const vitest = join(release, 'node_modules', 'vitest', 'vitest.mjs');
  if ((await run('node', [vitest, ...args], release)) === 0) return true;
  say(`compat: the Worker of ${name} does not work with the migrations of today`);
  return false;
}

/**
 * Runs the command.
 *
 * @param {string[]} args The arguments of the command.
 * @param {{ root?: string, temp?: string, run?: RunStep, print?: (line: string) => void }} [parts] What a
 *   test puts in the place of the repository, the folder for temporary files, the commands and the
 *   terminal.
 * @returns {Promise<number>} The exit code.
 */
export async function main(args, parts = {}) {
  const {
    root = ownRoot(),
    temp = process.env['RUNNER_TEMP'] || tmpdir(),
    run = runStep,
    print = summary,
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

  const folder = realpathSync(mkdtempSync(join(temp, 'pitchkin-compat-')));
  // Ctrl+C reaches the running step too. This one stays, to clear up when that has ended.
  const wait = () => print('compat: stopping');
  process.on('SIGINT', wait);
  let passed = false;
  try {
    passed = await runRelease(commit, tag, root, join(folder, 'release'), run, print);
  } catch (error) {
    print(`compat: ${logLine(error instanceof Error ? error.message : String(error))}`);
  }
  const left = await clear(root, folder);
  process.off('SIGINT', wait);
  if (left !== null) print(`compat: ${left} could not be deleted; delete it by hand`);
  if (passed) print(`compat: ok (${tag} on the migrations of today)`);
  return passed && left === null ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
