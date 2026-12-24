// Builds the app, in the flavor of one environment, into apps/web/build or apps/web/build-e2e.
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { flavorOf } from '../apps/web/config/flavor.ts';
import { checkBuild } from './check-build.mjs';
import { isMain } from './lib/cli.mjs';
import { git, ownRoot } from './lib/git.mjs';

/** @typedef {import('../apps/web/config/flavor.ts').Flavor} Flavor */
/** @typedef {import('../apps/web/config/flavor.ts').FlavorName} FlavorName */
/** @typedef {{ env: string, buildId?: string | undefined, killSwitch?: boolean | undefined }} Wanted */

export const USAGE =
  'usage: node scripts/app-build.mjs --env production|staging|e2e [--build-id <id>] [--kill-switch] [--require-config]';
/** The flavors that are built. Vite serves dev without a build. */
const BUILT = ['production', 'staging', 'e2e'];
/** What names a build. It becomes part of a cache's name and of a file. */
const BUILD_ID = /^[A-Za-z0-9.-]{1,40}$/;

/**
 * Puts together the flavor of an environment.
 *
 * @param {string} root The repository root.
 * @param {Wanted} wanted What the command asked for.
 * @returns {Flavor} The flavor.
 * @throws {Error} When wrangler.jsonc or BUILD_SHA holds something else than expected.
 */
export function readFlavor(root, { env, buildId, killSwitch }) {
  const text = readFileSync(join(root, 'wrangler.jsonc'), 'utf8');
  const { config } = ts.parseConfigFileTextToJson('wrangler.jsonc', text);
  const { vars } = env === 'production' ? config : config.env[env];
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const given = process.env['BUILD_SHA'] ?? '';
  if (given !== '' && !BUILD_ID.test(given))
    throw new Error('BUILD_SHA takes letters, digits, dots and hyphens, at most 40');
  const build = given || git(['rev-parse', 'HEAD'], root).slice(0, 7);
  return flavorOf(/** @type {FlavorName} */ (env), vars, {
    version,
    build,
    ...(buildId === undefined ? {} : { buildId }),
    ...(killSwitch === undefined ? {} : { killSwitch }),
  });
}

/**
 * Reads the command line.
 *
 * @param {string[]} argv The arguments.
 * @returns {(Wanted & { requireConfig: boolean }) | null} What they ask for, or null when they are wrong.
 */
function readArgs(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        env: { type: 'string' },
        'build-id': { type: 'string' },
        'kill-switch': { type: 'boolean', default: false },
        'require-config': { type: 'boolean', default: false },
      },
    });
    const { env = '', 'build-id': buildId } = values;
    if (!BUILT.includes(env) || (buildId !== undefined && !BUILD_ID.test(buildId))) return null;
    return {
      env,
      buildId,
      killSwitch: values['kill-switch'],
      requireConfig: values['require-config'],
    };
  } catch {
    return null;
  }
}

/**
 * Runs Vite's own entry file, without a shell, so a path with a space stays one path.
 *
 * @param {string} root The repository root.
 * @param {Flavor} flavor What to build.
 * @returns {Promise<number | null>} The exit code.
 */
function runVite(root, flavor) {
  const vite = createRequire(join(resolve(root), 'package.json')).resolve('vite/package.json');
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, NODE_ENV: 'production', PK_FLAVOR: JSON.stringify(flavor) };
  // SvelteKit builds otherwise when it believes that Vitest started it.
  delete env['VITEST'];
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(dirname(vite), 'bin', 'vite.js'), 'build'], {
      cwd: join(root, 'apps', 'web'),
      shell: false,
      stdio: 'inherit',
      windowsHide: true,
      env,
    });
    child.once('error', fail);
    child.once('close', done);
  });
}

/**
 * Builds the app.
 *
 * @param {string[]} argv The arguments.
 * @param {{ root?: string, print?: (line: string) => void, warn?: (line: string) => void, check?: typeof checkBuild }} [parts]
 *   Another repository, what writes a line or a warning, and what checks the build, for a test.
 * @returns {Promise<number>} The exit code.
 */
export async function appBuild(
  argv,
  { root = ownRoot(), print = console.log, warn = console.error, check = checkBuild } = {},
) {
  const wanted = readArgs(argv);
  if (wanted === null) {
    warn(USAGE);
    return 1;
  }
  try {
    const flavor = readFlavor(root, wanted);
    if (flavor.config.firebase.key === '') {
      warn(`warning: no Firebase key for ${flavor.name}; email sign-in will be off`);
      if (wanted.requireConfig) return 1;
    }
    const folder = join(root, 'apps', 'web', flavor.outDir);
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    const code = await runVite(root, flavor);
    if (code !== 0) {
      warn(`build: Vite failed with exit code ${code}`);
      return 1;
    }
    const problems = check(folder, flavor.name);
    for (const problem of problems) warn(`check-build: ${problem}`);
    if (problems.length > 0) return 1;
    print(`build: ${flavor.name} ${flavor.buildId} ok`);
    return 0;
  } catch (error) {
    warn(`build: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await appBuild(process.argv.slice(2));
