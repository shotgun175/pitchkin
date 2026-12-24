import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const HASHED = '_app/immutable/entry/app.pCG5HrZ7.js';
const APP = `/${HASHED}`;
const PATHS = ['/', APP, '/icons/icon-192.png', '/tt.js'];
const HERE = 'https://pitchkin.example.com';
const SELF = '$app/service-worker';
/** The hash of `tt b`, as the build writes it into the worker. */
const TT = createHash('sha256').update('tt b').digest('hex');

/** One cache in memory, by path. */
class FakeCache {
  readonly files = new Map<string, Response>();
  match = (path: string): Promise<Response | undefined> =>
    Promise.resolve(this.files.get(path)?.clone());
  put = (path: string, answer: Response): Promise<void> => {
    this.files.set(path, answer);
    return Promise.resolve();
  };
  keys = (): Promise<{ url: string }[]> =>
    Promise.resolve([...this.files.keys()].map((path) => ({ url: HERE + path })));
}

/** The caches of a browser. */
class FakeCaches {
  readonly all = new Map<string, FakeCache>();
  has = (name: string): Promise<boolean> => Promise.resolve(this.all.has(name));
  keys = (): Promise<string[]> => Promise.resolve([...this.all.keys()]);
  delete = (name: string): Promise<boolean> => Promise.resolve(this.all.delete(name));
  open = (name: string): Promise<FakeCache> => {
    const cache = this.all.get(name) ?? new FakeCache();
    this.all.set(name, cache);
    return Promise.resolve(cache);
  };
  match = async (path: string, { cacheName }: { cacheName: string }) =>
    this.all.get(cacheName)?.match(path);
  /** What is kept: the paths by cache, in the order of the alphabet. */
  get kept(): Record<string, string[]> {
    return Object.fromEntries(
      [...this.all].map(([name, { files }]) => [name, [...files.keys()].sort()]),
    );
  }
}

/** Loads a worker as a browser would, and gives what plays its part of the browser. */
async function start(file: 'service-worker' | 'service-worker-kill') {
  const heard = new Map<string, (event: object) => void>();
  const scope = {
    location: new URL(`${HERE}/service-worker.js`),
    addEventListener: (what: string, fn: (event: object) => void) => void heard.set(what, fn),
    skipWaiting: vi.fn(() => Promise.resolve()),
    registration: { unregister: vi.fn(() => Promise.resolve(true)) },
    clients: { matchAll: vi.fn((): Promise<object[]> => Promise.resolve([])) },
  };
  vi.resetModules();
  vi.doMock('$app/env', () => ({ version: 'b' }));
  vi.doMock('$app/manifest', () => ({
    immutable: [{ path: HASHED }],
    assets: [{ path: 'icons/icon-192.png' }, { path: 'tt.js' }, { path: 'robots.txt' }],
  }));
  vi.doMock(SELF, () => ({ self: scope }));
  vi.doMock('../../../src/lib/sw/stamp', () => ({ STAMP: `/tt.js:${TT}` }));
  // By its path, since its types are those of a worker and not of this test.
  const path = fileURLToPath(new URL(`../../../src/${file}.ts`, import.meta.url));
  await import(/* @vite-ignore */ path);
  /** Sends an event, and settles as what the worker does about it. */
  const send = async (what: string, more: object = {}): Promise<void> => {
    let work: Promise<unknown> = Promise.resolve();
    heard.get(what)?.({ ...more, waitUntil: (promise: Promise<unknown>) => (work = promise) });
    await work;
  };
  /** Asks for something, and gives the answer; undefined when the worker leaves it to the browser. */
  const ask = async (
    path: string,
    mode = 'no-cors',
    method = 'GET',
  ): Promise<string | undefined> => {
    let answer: Promise<Response> | undefined;
    const request = { url: HERE + path, mode, method };
    heard.get('fetch')?.({ request, respondWith: (given: Promise<Response>) => (answer = given) });
    return (await answer)?.text();
  };
  return { scope, send, ask };
}

let caches: FakeCaches;
/** What the server has, by path; what is not here is answered with the page, as a success. */
let server: Map<string, () => Response | Promise<Response>>;
const asked = vi.fn<(path: string, how: string) => void>();
const text = (body: string, type = 'text/javascript'): Response =>
  new Response(body, { headers: { 'content-type': type } });
const page = (build: string): Response => text(`page ${build} version: "${build}"`, 'text/html');

beforeEach(() => {
  caches = new FakeCaches();
  server = new Map([
    ['/', () => page('b')],
    [APP, () => text('app b')],
    ['/icons/icon-192.png', () => text('icon b', 'image/png')],
    ['/tt.js', () => text('tt b')],
  ]);
  asked.mockClear();
  vi.stubGlobal('caches', caches);
  vi.stubGlobal('fetch', async (from: string | { url: string }, init?: { cache: string }) => {
    const path = typeof from === 'string' ? from : new URL(from.url).pathname;
    asked(path, init?.cache ?? '');
    return (server.get(path) ?? (() => page('b')))();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Leaves the cache of an older build on the phone. */
async function withOld(): Promise<void> {
  const old = await caches.open('shell-a');
  for (const path of PATHS) await old.put(path, text(`${path} a`));
}
const OFFLINE = (): Promise<Response> => Promise.reject(new TypeError('offline'));

describe('the install', () => {
  it('keeps every file of the build, those without a hash from the server itself', async () => {
    const { send, scope } = await start('service-worker');
    await send('install');
    expect(caches.kept).toEqual({ 'shell-b': PATHS });
    expect(asked.mock.calls).toEqual([
      ['/', 'reload'],
      [APP, 'default'],
      ['/icons/icon-192.png', 'reload'],
      ['/tt.js', 'reload'],
    ]);
    expect(scope.skipWaiting).not.toHaveBeenCalled();
  });

  it.each([
    ['is an error', () => new Response('', { status: 500 })],
    ['does not come', OFFLINE],
    ['is the page', () => page('b')],
  ])('fails when a file %s, and leaves the old build as it was', async (_what, answer) => {
    await withOld();
    server.set('/tt.js', answer);
    const { send } = await start('service-worker');
    await expect(send('install')).rejects.toThrow('not_installed');
    expect(caches.kept).toEqual({ 'shell-a': PATHS });
  });

  it('fails when a file without a hash in its name is from another build', async () => {
    server.set('/tt.js', () => text('tt a'));
    const { send } = await start('service-worker');
    await expect(send('install')).rejects.toThrow('not_installed');
    expect(caches.kept).toEqual({});
  });

  it('fails when the page is from another build', async () => {
    server.set('/', () => page('c'));
    const { send } = await start('service-worker');
    await expect(send('install')).rejects.toThrow('not_installed');
    expect(caches.kept).toEqual({});
  });

  it('leaves the cache of its own build when that was there before', async () => {
    const { send } = await start('service-worker');
    await send('install');
    server.set('/tt.js', OFFLINE);
    await expect(send('install')).rejects.toThrow('not_installed');
    expect(caches.kept).toEqual({ 'shell-b': PATHS });
  });

  it('asks the server again when the browser had the page under the name of a script', async () => {
    const answers = [() => page('a'), () => text('app b')];
    server.set(APP, () => (answers.shift() ?? OFFLINE)());
    const { send, ask } = await start('service-worker');
    await send('install');
    expect(asked).toHaveBeenCalledWith(APP, 'reload');
    expect(await ask(APP)).toBe('app b');
  });

  it('gives up on a file that never comes', async () => {
    const limits: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms);
      return new AbortController().signal;
    });
    const { send } = await start('service-worker');
    await send('install');
    vi.restoreAllMocks();
    expect(limits).toHaveLength(PATHS.length);
    expect(Math.max(...limits)).toBeLessThanOrEqual(60_000);
  });
});

describe('the worker', () => {
  it('drops the other builds when its turn comes, and no other cache', async () => {
    await withOld();
    await caches.open('receipts');
    const { send } = await start('service-worker');
    await send('install');
    expect(Object.keys(caches.kept)).toContain('shell-a');
    await send('activate');
    expect(Object.keys(caches.kept)).toEqual(['receipts', 'shell-b']);
  });

  it('takes over when the page says so, and for nothing else', async () => {
    const { send, scope } = await start('service-worker');
    for (const data of [null, 'skip', {}, { t: 'pushed' }]) await send('message', { data });
    expect(scope.skipWaiting).not.toHaveBeenCalled();
    await send('message', { data: { t: 'skip' } });
    expect(scope.skipWaiting).toHaveBeenCalledOnce();
  });

  it('gives the kept page and files, and leaves the rest to the browser', async () => {
    const { send, ask } = await start('service-worker');
    await send('install');
    server.clear();
    asked.mockClear();
    for (const path of ['/', '/g/x?a=1']) expect(await ask(path, 'navigate')).toMatch(/^page b/);
    expect(await ask(APP)).toBe('app b');
    expect(asked).not.toHaveBeenCalled();
    for (const path of ['/api/sync', '/robots.txt', '/_app/version.json?server'])
      expect(await ask(path)).toBeUndefined();
    expect(await ask('/api/groups', 'navigate')).toBeUndefined();
    expect(await ask('/', 'navigate', 'POST')).toBeUndefined();
  });

  it('gives the page of the server when a kept file is gone, and the kept one offline', async () => {
    const { send, ask } = await start('service-worker');
    await send('install');
    caches.all.get('shell-b')?.files.delete(APP);
    server.set('/g/x', () => page('c'));
    expect(await ask('/g/x', 'navigate')).toMatch(/^page c/);
    expect(await ask(APP)).toBe('app b');
    server.set('/g/x', OFFLINE);
    expect(await ask('/g/x', 'navigate')).toMatch(/^page b/);
    expect(caches.kept).toEqual({ 'shell-b': PATHS.filter((path) => path !== APP) });
  });

  it.each([
    ['answers with an error', () => new Response('sorry', { status: 503 })],
    ['does not answer', () => new Promise<Response>(() => undefined)],
  ])('shows the kept page when a file is gone and the server %s', async (_what, answer) => {
    const { send, ask } = await start('service-worker');
    await send('install');
    caches.all.get('shell-b')?.files.delete(APP);
    server.set('/', answer);
    vi.useFakeTimers();
    const shown = ask('/', 'navigate');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await shown).toMatch(/^page b/);
  });

  it('waits for the server as long as it takes when no page is kept', async () => {
    const { ask } = await start('service-worker');
    server.set('/', () => new Promise((done) => setTimeout(done, 20_000, page('c'))));
    vi.useFakeTimers();
    const shown = ask('/', 'navigate');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await shown).toMatch(/^page c/);
    server.set('/', () => new Response('sorry', { status: 503 }));
    expect(await ask('/', 'navigate')).toBe('sorry');
  });

  it('does not ask the server for the page when only a picture is gone', async () => {
    const { send, ask } = await start('service-worker');
    await send('install');
    caches.all.get('shell-b')?.files.delete('/icons/icon-192.png');
    server.set('/', () => page('c'));
    expect(await ask('/', 'navigate')).toMatch(/^page b/);
  });

  // SvelteKit loads an address again that it cannot show, whenever this file names another version.
  it("names its own version as the one that loading again brings, and the server's when it is not whole", async () => {
    const { send, ask } = await start('service-worker');
    await send('install');
    vi.stubGlobal('Response', Object.assign(class extends Response {}, { json: undefined }));
    expect(await ask('/_app/version.json')).toBe('{"version":"b"}');
    server.set('/', () => page('c'));
    expect(await ask('/_app/version.json')).toBe('{"version":"b"}');
    caches.all.get('shell-b')?.files.delete(APP);
    expect(await ask('/_app/version.json')).toBe('{"version":"c"}');
    // Then the kept page is shown, and naming another version would have it load again without an end.
    server.set('/', () => new Response('', { status: 500 }));
    expect(await ask('/_app/version.json')).toBe('{"version":"b"}');
    server.set('/', () => text('no page of ours', 'text/html'));
    expect(await ask('/_app/version.json')).toBe('{"version":"b"}');
  });

  it('goes to the server when nothing is kept or the caches fail, and makes no cache', async () => {
    const { ask } = await start('service-worker');
    expect(await ask('/', 'navigate')).toMatch(/^page b/);
    expect(await ask(APP)).toBe('app b');
    expect(caches.kept).toEqual({});
    const fail = (): Promise<never> => Promise.reject(new Error('no'));
    Object.assign(caches, { has: fail, match: fail, open: fail });
    expect(await ask('/', 'navigate')).toMatch(/^page b/);
    expect(await ask(APP)).toBe('app b');
    server.set('/', OFFLINE);
    await expect(ask('/', 'navigate')).rejects.toThrow('offline');
  });
});

describe('the kill switch', () => {
  /** An open page. */
  const tab = (url: string) => ({ url, navigate: vi.fn(() => Promise.resolve(null)) });

  it('takes over at once, deletes every cache but the receipts, unregisters and loads the pages again', async () => {
    await withOld();
    await caches.open('receipts');
    const pages = [tab(`${HERE}/g/x?a=1#secret`), tab(`${HERE}/`)];
    const { send, scope, ask } = await start('service-worker-kill');
    scope.clients.matchAll.mockResolvedValue(pages);
    await send('install');
    expect(scope.skipWaiting).toHaveBeenCalledOnce();
    for (const each of pages)
      each.navigate.mockImplementation(() => {
        expect(caches.kept).toEqual({ receipts: [] });
        expect(scope.registration.unregister).toHaveBeenCalledOnce();
        return Promise.resolve(null);
      });
    await send('activate');
    expect(scope.clients.matchAll).toHaveBeenCalledWith({ type: 'window' });
    expect(pages.map(({ navigate }) => navigate.mock.calls)).toEqual([
      [[`${HERE}/g/x?a=1&again=1#secret`]],
      [[`${HERE}/`]],
    ]);
    expect(await ask('/', 'navigate')).toBeUndefined();
  });

  it.each(['fail', 'hang'])('does the rest when the steps before it %s', async (how) => {
    vi.useFakeTimers();
    const bad = (): Promise<never> =>
      how === 'fail' ? Promise.reject(new Error('no')) : new Promise(() => undefined);
    const pages = [tab(`${HERE}/a`), tab(`${HERE}/b`)];
    const { send, scope } = await start('service-worker-kill');
    scope.clients.matchAll.mockResolvedValue(pages);
    Object.assign(caches, { keys: bad });
    scope.registration.unregister.mockImplementation(bad);
    pages[0]?.navigate.mockImplementation(bad);
    const done = send('activate');
    await vi.advanceTimersByTimeAsync(15_000);
    await done;
    for (const { navigate } of pages) expect(navigate).toHaveBeenCalledOnce();
  });

  it('does not let one cache that cannot be deleted keep the others', async () => {
    await withOld();
    await caches.open('other');
    const { delete: drop } = caches;
    caches.delete = (name) => (name === 'shell-a' ? Promise.reject(new Error('no')) : drop(name));
    const { send, scope } = await start('service-worker-kill');
    await send('activate');
    expect(Object.keys(caches.kept)).toEqual(['shell-a']);
    expect(scope.registration.unregister).toHaveBeenCalledOnce();
  });
});
