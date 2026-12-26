// Writes licenses.txt into a build of the app: our own license, then the license and notice texts of every
// package whose code is in the app or in the Worker, then the font. What is in them comes from the module
// lists of the two builds, never from a list by hand.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { buildWorker } from './lib/wrangler.mjs';
import { licenseText } from './license-check.mjs';
import { packageName } from './lockfile-lint.mjs';

/** @typedef {import('../apps/web/config/flavor.ts').FlavorName} FlavorName */
/** @typedef {{ name: string, version: string, isFont: boolean, text: string }} Section What the file says of a package. */

/** The files of a package that have to be passed on with it, by a word anywhere in the name. */
const TERMS_FILE = /licen[cs]e|copying|notice|third[-_. ]?party/i;
/** Code and data, which may have such a word in the name, as check-licenses.js does. */
const CODE_FILE = /\.(?:[cm]?[jt]s|json|map)$/i;
/** Those that say nothing of what others may do with the package itself. */
const NOT_ITS_LICENSE = /notice|third[-_. ]?party/i;
/** The license that only fonts may have; check:licenses sees to that. */
const FONT_LICENSE = 'OFL-1.1';
/** Packages that are in every build, and a tool that is in none: a list without the first, or with the second, is wrong. */
const IN_EVERY_BUILD = ['svelte', 'dexie', 'valibot'];
const ONLY_BUILDS = 'lightningcss';

const LINE = '='.repeat(80);
const PACKAGES_ARE = `The app and its server hold code of the packages below, each under its own license.`;
const FONT_IS = 'The app shows headings and amounts in this font.';
const NAME_IS = `The name Pitchkin and its icon are not covered by any license above. All rights are reserved:
you may use them only to build and run Pitchkin as published, not for other projects or forks.`;

/**
 * Finds the packages that modules belong to.
 *
 * @param {string[]} ids The paths of the modules, whole or from the root of the repository.
 * @param {string} root The repository root.
 * @returns {string[]} The place of each package, as package-lock.json names it, sorted.
 */
export function packagesOf(ids, root) {
  const base = `${root.replaceAll('\\', '/')}/`;
  const keys = ids.flatMap((id) => {
    // A bundler puts NUL before a name of its own, also before the path of a file that it wraps.
    const path = id.replace(/^\0/, '').replaceAll('\\', '/');
    const isAbsolute = /^(?:\/|[A-Za-z]:\/)/.test(path);
    const own = path.startsWith(base)
      ? path.slice(base.length)
      : // The folder of the packages can be a link to that of another copy of the repository.
        path.slice(isAbsolute ? Math.max(path.indexOf('node_modules/'), 0) : 0);
    const key = /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(own)?.[0];
    if (key !== undefined) return key;
    // Code that a tool adds by itself, such as Vite's helper, has the name of the tool: NUL vite/a.js.
    const tool = /^\0((?:@[\w.-]+\/)?[\w-][\w.-]*)\//.exec(id)?.[1];
    return tool === undefined ? [] : `node_modules/${tool}`;
  });
  return [...new Set(keys)].sort();
}

/**
 * Reads what has to be said of each package.
 *
 * @param {string} root The repository root.
 * @param {string[]} keys The places of the packages.
 * @returns {Section[]} A section for each, by name.
 * @throws {Error} When one has no license text, or may not ship; the message names all of them.
 */
function sectionsOf(root, keys) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  /** @type {string[]} */
  const problems = [];
  const sections = keys.flatMap((key) => {
    const entry = lock.packages[key];
    if (entry === undefined) {
      problems.push(`${key} ships, but it is not in package-lock.json`);
      return [];
    }
    const name = entry.name ?? packageName(key);
    const { version } = entry;
    if (entry.dev === true)
      problems.push(`${name} ${version} ships, but the lockfile has it as a tool of development`);
    const installed = JSON.parse(readFileSync(join(root, key, 'package.json'), 'utf8')).version;
    if (installed !== version)
      problems.push(
        `${name} is ${version} in package-lock.json and ${installed} in node_modules; run npm ci`,
      );
    const files = readdirSync(join(root, key), { withFileTypes: true })
      .filter((file) => file.isFile() && TERMS_FILE.test(file.name) && !CODE_FILE.test(file.name))
      .map((file) => ({
        name: file.name,
        text: readFileSync(join(root, key, file.name), 'utf8')
          .replaceAll('\r\n', '\n')
          .trim(),
      }))
      .filter(({ text }) => text !== '');
    const licenses = files.filter((file) => !NOT_ITS_LICENSE.test(file.name));
    const others = files.filter((file) => NOT_ITS_LICENSE.test(file.name));
    if (licenses.length === 0) problems.push(`${name} ${version} ships without a license text`);
    const license = licenseText(entry.license);
    const text = [
      `${name} ${version} (${license})`,
      ...new Set([...licenses, ...others].map((file) => file.text)),
    ].join('\n\n');
    return [{ name, version, isFont: license === FONT_LICENSE, text }];
  });
  if (problems.length > 0) throw new Error(problems.join('\n'));
  /** @type {(section: Section) => string} */
  const order = ({ name, version }) => `${name} ${version}`;
  return sections.sort((a, b) => (order(a) < order(b) ? -1 : 1));
}

/**
 * Writes the text for a list of packages.
 *
 * @param {string} root The repository root.
 * @param {string[]} keys The places of the packages, from `packagesOf`.
 * @returns {string} The text.
 * @throws {Error} When a package has no license text, or may not ship.
 */
export function licensesText(root, keys) {
  const own = readFileSync(join(root, 'LICENSE'), 'utf8').replaceAll('\r\n', '\n').trim();
  const sections = sectionsOf(root, keys);
  const [fonts, packages] = [true, false].map((isFont) =>
    sections.filter((section) => section.isFont === isFont).map(({ text }) => text),
  );
  const parts = [`Pitchkin\n\n${own}`, PACKAGES_ARE, ...packages, FONT_IS, ...fonts, NAME_IS];
  return `${parts.join(`\n\n${LINE}\n\n`)}\n`;
}

/**
 * Lists the modules of the Worker.
 *
 * @param {string} environment The environment of wrangler.jsonc; production has the empty name.
 * @returns {Promise<string[]>} Their paths from the root of the repository.
 */
export async function workerModules(environment) {
  const folder = mkdtempSync(join(tmpdir(), 'pitchkin-modules-'));
  try {
    const metafile = join(folder, 'meta.json');
    await buildWorker(environment, folder, { metafile });
    /** @type {{ outputs: Record<string, { inputs: Record<string, unknown> }> }} */
    const { outputs } = JSON.parse(readFileSync(metafile, 'utf8'));
    return Object.values(outputs).flatMap(({ inputs }) => Object.keys(inputs));
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/**
 * Names the file that keeps which packages are in a build, for the check of it. It is beside the build and
 * not in it, because everything in a build is served.
 *
 * @param {string} folder The build.
 * @returns {string} Its path.
 */
function listFile(folder) {
  return join(dirname(folder), '.svelte-kit', 'shipped', `${basename(folder)}.json`);
}

/**
 * Writes licenses.txt for the build that Vite has just made.
 *
 * @param {string} root The repository root.
 * @param {FlavorName} flavor Which build it is.
 * @param {string} folder Its folder.
 * @param {typeof workerModules} [ofWorker] Lists the modules of the Worker, for a test.
 * @returns {Promise<void>}
 * @throws {Error} When the Worker does not build, or a package has no license text.
 */
export async function writeLicenses(root, flavor, folder, ofWorker = workerModules) {
  const lists = join(root, 'apps', 'web', '.svelte-kit', 'output', 'client', '.vite');
  const ofApp = ['client', 'serviceWorker'].flatMap((name) =>
    JSON.parse(readFileSync(join(lists, `modules-${name}.json`), 'utf8')),
  );
  const keys = packagesOf(
    [...ofApp, ...(await ofWorker(flavor === 'production' ? '' : flavor))],
    root,
  );
  writeFileSync(join(folder, 'licenses.txt'), licensesText(root, keys));
  mkdirSync(dirname(listFile(folder)), { recursive: true });
  writeFileSync(listFile(folder), JSON.stringify(keys));
}

/**
 * Checks licenses.txt against the packages that are in the build.
 *
 * @param {string} folder The build.
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function licensesProblems(folder, root) {
  const file = join(folder, 'licenses.txt');
  if (!existsSync(file)) return ['licenses.txt: is missing; build again'];
  if (!existsSync(listFile(folder)))
    return [
      'licenses.txt: nothing says which packages are in this build; check a build in the clone that made it',
    ];
  const text = readFileSync(file, 'utf8');
  /** @type {string[]} */
  const keys = JSON.parse(readFileSync(listFile(folder), 'utf8'));
  /** @type {Section[]} */
  let sections;
  try {
    sections = sectionsOf(root, keys);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return error.message.split('\n').map((problem) => `licenses.txt: ${problem}`);
  }
  const problems = sections
    .filter((section) => !text.includes(section.text))
    .map(({ name, version }) => `lacks ${name} ${version} or a part of its texts`);
  if (problems.length === 0 && text !== licensesText(root, keys))
    problems.push('is not what the build wrote; build again');
  const names = new Set(sections.map(({ name }) => name));
  for (const name of IN_EVERY_BUILD)
    if (!names.has(name)) problems.push(`does not name ${name}, which every build holds`);
  if (!sections.some(({ isFont }) => isFont))
    problems.push('does not name a font, which every build holds');
  if (names.has(ONLY_BUILDS)) problems.push(`names ${ONLY_BUILDS}, which only builds the app`);
  return problems.map((problem) => `licenses.txt: ${problem}`);
}
