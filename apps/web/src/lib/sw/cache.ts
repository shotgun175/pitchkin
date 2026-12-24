// What the service worker keeps and what it answers, as plain functions. Only the files of the build are
// ever kept, by name: nothing that the server says of a person goes near a cache.

/** How the name of every cache with a build's files starts. */
export const SHELL_PREFIX = 'shell-';

/**
 * Names the cache of a build. It goes by the build and not by its hashed files, because a change to a file
 * without a hash in its name, such as tt.js, has to replace the cache as well.
 */
export const shellName = (buildId: string): string => `${SHELL_PREFIX}${buildId}`;

/** The cache with the pictures of receipts that wait to be sent. The person made them, so no build deletes them. */
export const RECEIPTS = 'receipts';

/** What a page says to the worker: it may take over from the one before it. */
export type PageMessage = { t: 'skip' };
/** What the worker says to its pages: a push came, or the person tapped a notice about a path. */
export type WorkerMessage = { t: 'pushed' } | { t: 'open'; path: string };

/**
 * Static files that the app starts without: what only servers and stores read, what is big and rarely
 * wanted, and version.json, which the worker answers by itself.
 */
const LEFT_OUT = [
  /^\/(?:_headers|robots\.txt|licenses\.txt|service-worker\.js|_app\/version\.json)$/,
  /^\/(?:ocr|\.well-known)\//,
  /-512\.png$/,
];

/**
 * Where a build says its version. SvelteKit asks here whenever it cannot show an address, and loads that
 * again when the answer is another version than the page's. The worker would give the same old page, and so
 * on without an end; so it answers with what loading again brings. A query asks the server itself.
 */
const VERSION = '/_app/version.json';

/** What answers for itself: the API, and the files that sites have by agreement. */
const NOT_OURS = /^\/(?:api|\.well-known)\//;

/** Gives a path with the one slash that a request has. */
const rooted = ({ path }: { path: string }): string => `/${path.replace(/^\/+/, '')}`;

/** Says whether the name of a file changes whenever the file does. */
export const isHashed = (path: string): boolean => path.startsWith('/_app/immutable/');

/**
 * Lists what a start without a network needs.
 *
 * @param immutable The hashed files of the build.
 * @param assets The static files.
 * @returns The paths, each once and the page first.
 */
export function precacheList(immutable: { path: string }[], assets: { path: string }[]): string[] {
  const files = assets.map(rooted).filter((path) => !LEFT_OUT.some((rule) => rule.test(path)));
  return [...new Set(['/', ...immutable.map(rooted), ...files])];
}

/** Says whether the app starts without a file: a picture or a font that is gone leaves no empty screen. */
const isNeeded = (path: string): boolean => path === '/' || /\.(?:js|css)$/.test(path);

/** Says whether nothing that the start needs is missing among the paths that are there. */
export function isWhole(list: Iterable<string>, there: Iterable<string>): boolean {
  const paths = new Set(there);
  return [...list].every((path) => paths.has(path) || !isNeeded(path));
}

/** Reads the hashes that the build wrote into the worker, by path. */
export const hashesOf = (stamp: string): ReadonlyMap<string, string> =>
  new Map(stamp.split(',').map((entry) => entry.split(':', 2) as [string, string]));

/**
 * Says whether an answer is the file that was asked for. The server gives the page, as a success, for every
 * address that it has no file for: kept in place of a script it would leave an empty screen for good.
 */
export function isRightAnswer(
  path: string,
  answer: Pick<Response, 'status' | 'redirected' | 'headers'>,
): boolean {
  const isPage = /^text\/html\b/i.test(answer.headers.get('content-type') ?? '');
  return answer.status === 200 && !answer.redirected && isPage === (path === '/');
}

/** Finds the build that a page is from; null when it is no page of the app. */
export const versionOf = (html: string): string | null =>
  /\bversion: "([^"]+)"/.exec(html)?.[1] ?? null;

/**
 * Says whether a page belongs to a build. While a new version spreads, the worker may come from one build
 * and the page from another, whose files the cache would not have.
 */
export const isPageOf = (html: string, buildId: string): boolean => versionOf(html) === buildId;

/**
 * Says who answers a request.
 *
 * @param method Its method.
 * @param url Its address.
 * @param mode Its mode, which is `navigate` for the address of a page.
 * @param origin Where the app is.
 * @param precached The paths that the cache of this build has.
 * @returns `shell` for the kept page, `cached` for a kept file, `version` for the version that a page of
 *   the app would have if it were loaded again, `pass` when the browser does it alone.
 */
export function route(
  method: string,
  url: URL,
  mode: RequestMode,
  origin: string,
  precached: ReadonlySet<string>,
): 'shell' | 'cached' | 'version' | 'pass' {
  const { pathname, search } = url;
  if (method !== 'GET' || url.origin !== origin || NOT_OURS.test(pathname)) return 'pass';
  const isPage = !pathname.slice(pathname.lastIndexOf('/')).includes('.');
  if (mode === 'navigate' && isPage) return 'shell';
  if (mode !== 'navigate' && pathname === VERSION && search === '') return 'version';
  return precached.has(pathname) ? 'cached' : 'pass';
}
