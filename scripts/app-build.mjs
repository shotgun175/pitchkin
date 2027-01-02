// Builds the app, in the flavor of one environment, into apps/web/build or apps/web/build-e2e.
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { flavorOf } from '../apps/web/config/flavor.ts';
import {
  buildCatalogs,
  floorTextsOf,
  readMessages,
} from '../apps/web/src/lib/i18n/catalog-plugin.ts';
import { STAMP } from '../apps/web/src/lib/sw/stamp.ts';
import { checkBuild, workerStamp } from './check-build.mjs';
import { isMain } from './lib/cli.mjs';
import { git, ownRoot } from './lib/git.mjs';
import { writeLicenses } from './licenses-txt.mjs';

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

/** The texts of floor.js, as JSON between its two marks. */
const FLOOR_TEXTS = /(\/\* texts \*\/[^{]*?\bvar texts = )(\{.*\})(;\n\s*\/\* end of texts \*\/)/;

/**
 * Reads the texts that a floor.js holds.
 *
 * @param {string} source The script.
 * @returns {Record<string, readonly [oldTitle: string, oldText: string, blockedTitle: string, blockedText: string]>}
 *   By language, the title and the text for an old phone, then those for blocked storage.
 * @throws {Error} When the marks are gone.
 */
export function floorTexts(source) {
  const found = FLOOR_TEXTS.exec(source)?.[2];
  if (found === undefined) throw new Error('floor.js has no texts between its marks');
  return JSON.parse(found);
}

/**
 * Writes the texts of every language into floor.js, which loads no other file.
 *
 * @param {string} source The script.
 * @param {ReturnType<typeof floorTexts>} texts The four texts by language, English among them.
 * @returns {string} The script with these texts.
 */
export function withFloorTexts(source, texts) {
  if (texts['en'] === undefined) throw new Error('floor.js needs the English texts');
  for (const [language, four] of Object.entries(texts))
    if (four.length !== 4) throw new Error(`floor.js needs four texts for ${language}`);
  floorTexts(source);
  // Browsers of that age end a line at these two, even inside a string.
  const json = JSON.stringify(texts).replace(
    /[\u2028\u2029]/g,
    (sign) => `\\u${sign.charCodeAt(0).toString(16)}`,
  );
  return source.replace(FLOOR_TEXTS, (_, before, __, after) => `${before}${json}${after}`);
}

/**
 * Reads the texts of floor.js in every language of a build.
 *
 * @param {string} root The repository root.
 * @param {Flavor} flavor The build.
 * @returns {ReturnType<typeof floorTexts>} The title and the text by language.
 * @throws {Error} When a text of the catalog cannot be read.
 */
export function readFloorTexts(root, flavor) {
  const folder = join(root, 'apps', 'web', 'src', 'lib', 'i18n', 'messages');
  const { catalogs, problems } = buildCatalogs(readMessages(folder), flavor.pseudo);
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return floorTextsOf(catalogs);
}

/**
 * Writes the hashes of the files that have none in their name into the service worker.
 *
 * @param {string} source The script.
 * @param {string} stamp The hashes, from `workerStamp`.
 * @returns {string} The script with them.
 * @throws {Error} When the script does not hold the mark for them exactly once.
 */
export function withStamp(source, stamp) {
  const parts = source.split(STAMP);
  if (parts.length !== 2) throw new Error('service-worker.js has no one place for the hashes');
  return parts.join(stamp);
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
 * @param {{ root?: string, print?: (line: string) => void, warn?: (line: string) => void, check?: typeof checkBuild, licenses?: (root: string, flavor: FlavorName, folder: string) => Promise<void> }} [parts]
 *   Another repository, what writes a line or a warning, what checks the build, and what writes the texts of
 *   the licenses, for a test.
 * @returns {Promise<number>} The exit code.
 */
export async function appBuild(
  argv,
  {
    root = ownRoot(),
    print = console.log,
    warn = console.error,
    check = checkBuild,
    licenses = writeLicenses,
  } = {},
) {
  const wanted = readArgs(argv);
  if (wanted === null) {
    warn(USAGE);
    return 1;
  }
  try {
    const flavor = readFlavor(root, wanted);
    const lacksKey = flavor.config.firebase.key === '';
    const noKey = `warning: no Firebase key for ${flavor.name}; email sign-in will be off`;
    if (lacksKey) {
      warn(noKey);
      if (wanted.requireConfig) return 1;
    }
    const texts = readFloorTexts(root, flavor);
    const folder = join(root, 'apps', 'web', flavor.outDir);
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    const code = await runVite(root, flavor);
    if (code !== 0) {
      warn(`build: Vite failed with exit code ${code}`);
      return 1;
    }
    const floor = join(folder, 'floor.js');
    writeFileSync(floor, withFloorTexts(readFileSync(floor, 'utf8'), texts));
    await licenses(root, flavor.name, folder);
    // Last of all files, because it says what the others hold.
    const worker = join(folder, 'service-worker.js');
    if (!flavor.killSwitch)
      writeFileSync(worker, withStamp(readFileSync(worker, 'utf8'), workerStamp(folder)));
    const problems = check(folder, flavor.name);
    for (const problem of problems) warn(`check-build: ${problem}`);
    if (problems.length > 0) return 1;
    print(`build: ${flavor.name} ${flavor.buildId} ok`);
    if (lacksKey) warn(noKey);
    // Last, so that nobody deploys it by accident.
    if (flavor.killSwitch)
      warn(
        'warning: this build has the kill switch: its worker takes the offline app off every phone that opens it',
      );
    return 0;
  } catch (error) {
    warn(`build: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await appBuild(process.argv.slice(2));
