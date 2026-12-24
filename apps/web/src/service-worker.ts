// The service worker: it keeps the files of one build on the phone, so that the app opens without a
// network, and every page gets its scripts from the build that it is from. It answers for those files and
// its version, and for nothing else: no request to the API passes through it, and nothing is stored
// outside the install. It also shows a notice for every push message, and brings the app when it is tapped.
import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { self } from '$app/service-worker';
import { peekSetting } from './lib/db/peek';
import { pickLocale } from './lib/i18n/locale';
import {
  isHashed,
  isPageOf,
  isRightAnswer,
  isWhole,
  precacheList,
  route,
  SHELL_PREFIX,
  shellName,
  type PageMessage,
  type WorkerMessage,
} from './lib/sw/cache';
import { NOTICE_LOCALES, noticeFor } from './lib/sw/notice';

const CACHE = shellName(version);
const PRECACHE = new Set(precacheList(immutable, assets));
/**
 * How long one file may take. An install that hangs would keep every later worker from its turn, the one
 * that takes the app off the phone included.
 */
const PATIENCE = 60_000;

/** Asks the server for a file. */
const load = (path: string, cache: RequestCache): Promise<Response> =>
  fetch(path, { cache, signal: AbortSignal.timeout(PATIENCE) });

/** Puts one file of this build into the cache, or fails. */
async function keep(cache: Cache, path: string): Promise<void> {
  let answer = await load(path, isHashed(path) ? 'default' : 'reload');
  // What the browser has under a hashed name may be the page, which a server without the file gave it.
  if (isHashed(path) && !isRightAnswer(path, answer)) answer = await load(path, 'reload');
  if (!isRightAnswer(path, answer)) throw new Error('wrong_file');
  if (path === '/' && !isPageOf(await answer.clone().text(), version))
    throw new Error('other_build');
  await cache.put(path, answer);
}

/** Fills the cache of this build. When one file fails, all of it does, and the worker before this one stays. */
async function install(): Promise<void> {
  const isNew = !(await caches.has(CACHE));
  const cache = await caches.open(CACHE);
  const files = await Promise.allSettled([...PRECACHE].map((path) => keep(cache, path)));
  if (files.every(({ status }) => status === 'fulfilled')) return;
  // A half is of no use and takes room. A cache that was there before may be the one that is in use.
  if (isNew) await caches.delete(CACHE);
  throw new Error('not_installed');
}

/** Deletes the files of the other builds, and no other cache. */
async function dropOthers(): Promise<void> {
  for (const name of await caches.keys())
    if (name.startsWith(SHELL_PREFIX) && name !== CACHE) await caches.delete(name);
}

/** Gives the kept page, and whether everything that it needs is kept too; null when it is gone. */
async function keptPage(): Promise<{ page: Response; isAll: boolean } | null> {
  try {
    // Opening a cache makes it, and a phone that was emptied has to stay so.
    if (!(await caches.has(CACHE))) return null;
    const cache = await caches.open(CACHE);
    const [page, files] = await Promise.all([cache.match('/'), cache.keys()]);
    const paths = files.map(({ url }) => new URL(url).pathname);
    return page === undefined ? null : { page, isAll: isWhole(PRECACHE, paths) };
  } catch {
    return null;
  }
}

/**
 * Answers for every address of the app. A browser may have thrown away a part of the cache: then the page
 * of the server comes first, because the kept one may name scripts that nobody has any more.
 */
async function givePage(request: Request): Promise<Response> {
  const kept = await keptPage();
  if (kept?.isAll === true) return kept.page;
  try {
    return await fetch(request);
  } catch (error) {
    if (kept !== null) return kept.page;
    throw error;
  }
}

/** Answers with a kept file, or with the server's when it is gone. */
async function giveFile(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  const kept = await caches.match(pathname, { cacheName: CACHE }).catch(() => undefined);
  return kept ?? fetch(request);
}

/** Says which version a page would have if it were loaded again now. */
async function giveVersion(request: Request): Promise<Response> {
  const kept = await keptPage();
  return kept?.isAll === true ? Response.json({ version }) : fetch(request);
}

/** Reads a push message; one that is no JSON, or that the browser gives nothing of, is undefined. */
function readPush(data: PushMessageData | null): unknown {
  try {
    return data?.json();
  } catch {
    return undefined;
  }
}

/** Shows the notice of a push message, whatever it holds. */
async function showNotice(payload: unknown): Promise<void> {
  const locale = pickLocale(await peekSetting('language'), navigator.languages, NOTICE_LOCALES);
  const { title, body, tag, path } = noticeFor(payload, locale);
  await self.registration.showNotification(title, {
    body,
    tag,
    lang: locale,
    icon: '/icons/icon-192.png',
    data: { path },
    // A second notice of a kind makes itself heard as the first one did. The types do not know it.
    ...{ renotify: true },
  });
}

/** Lists the open pages of the app, the one that somebody used last first. */
const openPages = (): Promise<readonly WindowClient[]> =>
  self.clients.matchAll({ type: 'window', includeUncontrolled: true });

/** Tells the open pages that there is something new, so that they fetch it. */
async function tellPages(): Promise<void> {
  for (const page of await openPages()) page.postMessage({ t: 'pushed' } satisfies WorkerMessage);
}

/**
 * Brings the app to where a notice leads. A page that is open is only told: it may hold a text that is not
 * saved, and asks before it goes there.
 */
async function openApp(path: string): Promise<void> {
  const [page] = await openPages();
  if (page === undefined) {
    await self.clients.openWindow(path);
    return;
  }
  // First, because a browser may refuse to bring the page to the front.
  page.postMessage({ t: 'open', path } satisfies WorkerMessage);
  await page.focus();
}

self.addEventListener('install', (event) => event.waitUntil(install()));

// It does not take over pages that are open: the first visit goes on as it began, the next one is the worker's.
self.addEventListener('activate', (event) => event.waitUntil(dropOthers()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { origin } = self.location;
  const who = route(request.method, new URL(request.url), request.mode, origin, PRECACHE);
  if (who === 'shell') event.respondWith(givePage(request));
  else if (who === 'cached') event.respondWith(giveFile(request));
  else if (who === 'version') event.respondWith(giveVersion(request));
});

self.addEventListener('message', (event) => {
  const message = event.data as Partial<PageMessage> | null;
  if (message?.t === 'skip') event.waitUntil(self.skipWaiting());
});

self.addEventListener('push', (event) => {
  event.waitUntil(Promise.all([showNotice(readPush(event.data)), tellPages()]));
});

self.addEventListener('notificationclick', (event) => {
  const { notification } = event;
  notification.close();
  event.waitUntil(openApp((notification.data as { path: string }).path));
});
