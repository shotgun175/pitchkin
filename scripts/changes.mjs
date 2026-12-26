// The changes job (spec 12.8): which areas a change touched, so jobs can skip steps nothing could
// affect, and whether a worker-runtime package or compatibility_date moved, which reruns the staging
// CPU probe before the next production tag (spec 12.7).
import { appendFileSync } from 'node:fs';
import { isMain, logLine } from './lib/cli.mjs';
import { git, readAtRef, repoRoot } from './lib/git.mjs';

/** Packages whose update reruns the staging CPU probe (spec 12.7). */
export const RUNTIME_PACKAGES = [
  'hono',
  'jose',
  '@simplewebauthn/server',
  '@block65/webcrypto-web-push',
  'valibot',
];

/** Files whose change can affect the Worker that the compat job runs. */
const COMPAT_FILES = ['wrangler.jsonc', 'package.json', 'package-lock.json'];

/** The page, the parts, colors, words and fonts of every screen, and the end-to-end tests themselves. */
const EVERY_SCREEN = [
  'apps/web/src/lib/ui/',
  'apps/web/src/lib/i18n/messages/',
  'apps/web/src/app.css',
  'apps/web/src/app.html',
  'apps/web/static/',
  'e2e/',
];

/**
 * @typedef {object} Changes
 * @property {boolean} docsOnly Only handbook/ files or root Markdown changed.
 * @property {boolean} compat A Worker, shared package, Wrangler or dependency file changed.
 * @property {string[]} routes Changed files that can change how a screen looks: those of a route, and those that
 *   concern every screen.
 */

/**
 * Classifies changed paths; no paths means everything counts as changed.
 *
 * @param {string[]} paths Changed paths.
 * @returns {Changes} The classification.
 */
export function classify(paths) {
  if (paths.length === 0) return { docsOnly: false, compat: true, routes: [] };
  return {
    docsOnly: paths.every((path) => path.startsWith('handbook/') || /^[^/]+\.md$/.test(path)),
    compat: paths.some(
      (path) =>
        path.startsWith('apps/worker/') ||
        path.startsWith('packages/') ||
        COMPAT_FILES.includes(path),
    ),
    routes: paths.filter((path) =>
      ['apps/web/src/routes/', ...EVERY_SCREEN].some((place) => path.startsWith(place)),
    ),
  };
}

/**
 * Says whether two package.json or package-lock.json texts differ only in the root version
 * fields that the release skill's patch bump writes.
 *
 * @param {string | null} before The file at the base.
 * @param {string | null} after The file at the head.
 * @returns {boolean} True when only the version moved.
 */
export function versionBumpOnly(before, after) {
  if (before === null || after === null) return false;
  /** @param {string} text @returns {string} */
  const strip = (text) => {
    const data = JSON.parse(text);
    delete data.version;
    if (data.packages && data.packages['']) delete data.packages[''].version;
    return JSON.stringify(data);
  };
  try {
    return strip(before) === strip(after);
  } catch {
    return false;
  }
}

/**
 * Lists the worker-runtime packages and the compatibility date that moved.
 *
 * @param {string | null} beforeLock package-lock.json at the base.
 * @param {string | null} afterLock package-lock.json at the head.
 * @param {string | null} beforeWrangler wrangler.jsonc at the base.
 * @param {string | null} afterWrangler wrangler.jsonc at the head.
 * @returns {string[]} One line per move, such as "hono 4.13.13 -> 4.13.14".
 */
export function runtimeMoved(beforeLock, afterLock, beforeWrangler, afterWrangler) {
  /**
   * @param {string | null} text A lockfile's text.
   * @param {string} name A package name.
   * @returns {string} Its installed versions, or "absent".
   */
  const versions = (text, name) => {
    if (text === null) return 'absent';
    /** @type {Record<string, { version?: string }>} */
    const packages = JSON.parse(text).packages ?? {};
    const found = Object.entries(packages)
      .filter(([key]) => key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`))
      .map(([, entry]) => entry.version ?? '')
      .filter((version) => version !== '');
    return found.length === 0 ? 'absent' : [...new Set(found)].sort().join(', ');
  };
  /** @param {string | null} text @returns {string} */
  const compatibilityDate = (text) =>
    /"compatibility_date"\s*:\s*"([^"]+)"/.exec(text ?? '')?.[1] ?? 'absent';
  /** @type {string[]} */
  const moved = [];
  for (const name of RUNTIME_PACKAGES) {
    const before = versions(beforeLock, name);
    const after = versions(afterLock, name);
    if (before !== after) moved.push(`${name} ${before} -> ${after}`);
  }
  const dateBefore = compatibilityDate(beforeWrangler);
  const dateAfter = compatibilityDate(afterWrangler);
  if (dateBefore !== dateAfter) moved.push(`compatibility_date ${dateBefore} -> ${dateAfter}`);
  return moved;
}

/**
 * Writes outputs for GitHub Actions when it is running, and prints them.
 *
 * @param {Record<string, string>} outputs Output names and values.
 * @returns {void}
 */
function emit(outputs) {
  const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`);
  const file = process.env['GITHUB_OUTPUT'];
  if (file) appendFileSync(file, `${lines.join('\n')}\n`);
  for (const line of lines) console.log(logLine(line));
}

if (isMain(import.meta.url)) {
  const root = repoRoot();
  const args = process.argv.slice(2);
  /** @param {string} flag @returns {string} */
  const option = (flag) => {
    const at = args.indexOf(flag);
    return at === -1 ? '' : (args[at + 1] ?? '');
  };
  const base = option('--base');
  const head = option('--head') || 'HEAD';
  const all = args.includes('--all') || base === '' || /^0+$/.test(base);
  /** @type {string[]} */
  let paths = [];
  /** @type {string[]} */
  let moved = [];
  if (!all) {
    const mergeBase = git(['merge-base', base, head], root).trim();
    // Without --no-renames a move shows only its new path, which hides the area it left.
    paths = git(['diff', '-z', '--no-renames', '--name-only', mergeBase, head], root)
      .split('\0')
      .filter((path) => path !== '')
      .filter(
        (path) =>
          !(
            ['package.json', 'package-lock.json'].includes(path) &&
            versionBumpOnly(readAtRef(mergeBase, path, root), readAtRef(head, path, root))
          ),
      );
    moved = runtimeMoved(
      readAtRef(mergeBase, 'package-lock.json', root),
      readAtRef(head, 'package-lock.json', root),
      readAtRef(mergeBase, 'wrangler.jsonc', root),
      readAtRef(head, 'wrangler.jsonc', root),
    );
  }
  const changes = classify(paths);
  emit({
    docs_only: String(changes.docsOnly),
    compat: String(changes.compat),
    routes: JSON.stringify(changes.routes),
    runtime_moved: JSON.stringify(moved),
  });
  if (moved.length > 0) {
    console.log(
      `::notice title=Rerun the staging CPU probe::${logLine(moved.join('; '))}. Rerun scripts/cpu-probe.mjs on staging before the next production tag.`,
    );
  }
}
