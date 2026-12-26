// The size of the built app against size-budgets.json: what a phone loads before it shows the first page,
// what each other page adds, the styles, the service worker, what that keeps on the phone, and the fonts.
// check:bundle does the same for the Worker, whose two budgets are in the same file.
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { precacheList } from '../apps/web/src/lib/sw/cache.ts';
import { filesOf } from './check-build.mjs';
import { isMain, report } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';

/**
 * The figures that have a budget, in the order they are printed. The names with Gzip are bytes after gzip,
 * fontFiles is a number of files, and the others are bytes.
 */
export const BUDGETS = [
  'shellJsGzip',
  'routeChunkGzip',
  'cssGzip',
  'serviceWorkerGzip',
  'precache',
  'fontFiles',
  'fontFile',
];

/** @typedef {{ name: string, bytes: number, of?: string }} Figure What was measured, and of which route or file. */
/** @typedef {{ file: string, name?: string, imports?: string[] }} Chunk A script in Vite's manifest. */
/** @typedef {{ id: string, page: { layouts: (number | undefined)[], errors: (number | undefined)[], leaf: number } | null }} Route */

/**
 * Finds the largest of some figures.
 *
 * @param {string} name The name of the budget.
 * @param {{ of: string, bytes: number }[]} all What each one weighs.
 * @returns {Figure} The largest; 0 when there is none.
 */
function largest(name, all) {
  const [first] = all.toSorted((a, b) => b.bytes - a.bytes);
  return first === undefined ? { name, bytes: 0 } : { name, ...first };
}

/**
 * Measures the built app.
 *
 * @param {string} root The repository root.
 * @returns {Promise<Figure[]>} One figure for each budget.
 * @throws {Error} When there is no build, or one that does not fit SvelteKit's own output.
 */
export async function figuresOf(root) {
  const web = join(root, 'apps', 'web');
  const folder = join(web, 'build');
  const output = join(web, '.svelte-kit', 'output');
  const manifestFile = join(output, 'client', '.vite', 'manifest.json');
  if (!existsSync(join(folder, 'index.html')) || !existsSync(manifestFile))
    throw new Error('Run npm run build first.');
  /** @type {Record<string, Chunk>} */
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  // Every flavor writes the manifest to the same place, so it may be of a build in another folder.
  for (const { file } of Object.values(manifest))
    if (!existsSync(join(folder, file)))
      throw new Error(
        `${file} is not in apps/web/build, which is of another build. Run npm run build again.`,
      );

  /** @type {(path: string) => number} */
  const bytes = (path) => readFileSync(join(folder, path)).length;
  /** @type {(paths: Iterable<string>) => number} */
  const gzip = (paths) =>
    [...paths].reduce(
      (total, path) => total + gzipSync(readFileSync(join(folder, path)), { level: 9 }).length,
      0,
    );
  const chunks = Object.values(manifest);
  /** @type {(chunk: Chunk, found: Set<string>) => Set<string>} */
  const withImports = (chunk, found) => {
    if (found.has(chunk.file)) return found;
    found.add(chunk.file);
    for (const key of chunk.imports ?? []) {
      const imported = manifest[key];
      if (imported === undefined)
        throw new Error(`the manifest has no ${key}, which ${chunk.file} imports`);
      withImports(imported, found);
    }
    return found;
  };

  const page = readFileSync(join(folder, 'index.html'), 'utf8');
  /** @type {Set<string>} */
  const shell = new Set();
  for (const [, path = ''] of page.matchAll(/["']\/([\w./-]+\.js)["']/g)) {
    // The browser loads the worker beside the page, and it has a budget of its own.
    if (path === 'service-worker.js') continue;
    if (!existsSync(join(folder, path)))
      throw new Error(`index.html names ${path}, which is not there`);
    const chunk = chunks.find(({ file }) => file === path);
    // tt.js and floor.js are copied as they are, so the manifest does not know them.
    if (chunk === undefined) shell.add(path);
    else withImports(chunk, shell);
  }
  // Without these two the page is written in a way that is not read here, and the shell would seem small.
  for (const name of ['entry/start', 'entry/app'])
    if (!chunks.some((chunk) => chunk.name === name && shell.has(chunk.file)))
      throw new Error(`index.html does not name the script ${name}`);
  /** @type {{ manifest: { routes: Route[] } }} */
  const { manifest: server } = await import(
    pathToFileURL(join(output, 'server', 'manifest-full.js')).href
  );
  /** @type {(route: Route, found: Set<string>) => Set<string>} */
  const addRoute = ({ id, page }, found) => {
    for (const node of [...(page?.layouts ?? []), ...(page?.errors ?? []), page?.leaf]) {
      if (node === undefined) continue;
      const chunk = chunks.find(({ name }) => name === `nodes/${node}`);
      if (chunk === undefined) throw new Error(`the manifest has no node ${node} of ${id}`);
      withImports(chunk, found);
    }
    return found;
  };
  const first = server.routes.find(({ id }) => id === '/');
  if (first === undefined) throw new Error('there is no route /');
  addRoute(first, shell);
  const routes = server.routes
    .filter(({ page }) => page !== null)
    .map((route) => {
      const own = [...addRoute(route, new Set())].filter((path) => !shell.has(path));
      return { of: route.id, bytes: gzip(own) };
    });

  const files = filesOf(folder);
  const isHashed = (/** @type {string} */ path) => path.startsWith('_app/immutable/');
  const kept = precacheList(
    files.filter(isHashed).map((path) => ({ path })),
    files.filter((path) => !isHashed(path) && path !== 'index.html').map((path) => ({ path })),
  ).map((path) => (path === '/' ? 'index.html' : path.slice(1)));
  const fonts = files.filter((path) => /\.(?:woff2?|ttf|otf)$/.test(path));
  return [
    { name: 'shellJsGzip', bytes: gzip(shell) },
    largest('routeChunkGzip', routes),
    { name: 'cssGzip', bytes: gzip(files.filter((path) => path.endsWith('.css'))) },
    { name: 'serviceWorkerGzip', bytes: gzip(['service-worker.js']) },
    { name: 'precache', bytes: kept.reduce((total, path) => total + bytes(path), 0) },
    { name: 'fontFiles', bytes: fonts.length },
    largest(
      'fontFile',
      fonts.map((path) => ({ of: basename(path), bytes: bytes(path) })),
    ),
  ];
}

/**
 * Compares the figures with their budgets.
 *
 * @param {Figure[]} figures What was measured.
 * @param {Partial<Record<string, unknown>>} budgets The content of size-budgets.json.
 * @returns {string[]} Problems.
 */
export function sizeProblems(figures, budgets) {
  return figures.flatMap(({ name, bytes, of }) => {
    const most = budgets[name];
    if (typeof most !== 'number' || !Number.isSafeInteger(most) || most <= 0)
      return [`size-budgets.json: ${name} is not a whole number above 0`];
    const what = of === undefined ? name : `${name} (${of})`;
    return bytes > most
      ? [`${what} is ${bytes}, ${bytes - most} above its budget of ${most} in size-budgets.json`]
      : [];
  });
}

/**
 * Writes the figures out.
 *
 * @param {Figure[]} figures What was measured.
 * @param {Partial<Record<string, unknown>>} budgets The content of size-budgets.json.
 * @returns {string[]} One line for each.
 */
export function budgetLines(figures, budgets) {
  return figures.map(
    ({ name, bytes, of }) =>
      `${name} ${bytes} of ${budgets[name] ?? 'no budget'}${of === undefined ? '' : ` (${of})`}`,
  );
}

if (isMain(import.meta.url)) {
  /** @type {string[]} */
  let problems;
  try {
    const figures = await figuresOf(ownRoot());
    const budgets = JSON.parse(readFileSync(join(ownRoot(), 'size-budgets.json'), 'utf8'));
    for (const line of budgetLines(figures, budgets)) console.log(line);
    problems = sizeProblems(figures, budgets);
  } catch (error) {
    problems = [error instanceof Error ? error.message : String(error)];
  }
  report('size-check', problems);
}
