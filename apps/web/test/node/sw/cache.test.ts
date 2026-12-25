import { describe, expect, it } from 'vitest';
import {
  isPageOf,
  isRightAnswer,
  isWhole,
  precacheList,
  route,
  shellName,
  SHELL_PREFIX,
} from '../../../src/lib/sw/cache';

const ORIGIN = 'https://pitchkin.example.com';
const HASHED = '/_app/immutable/entry/app.pCG5HrZ7.js';
const IMMUTABLE = [HASHED, '/_app/immutable/assets/0.B0AerFlT.css'].map((path) => ({ path }));
const KEPT = ['base.css', 'tt.js', 'floor.js', 'manifest.webmanifest', 'fonts/OFL.txt'];
const ICONS = ['icons/icon-192.png', 'icons/apple-touch-icon.png', 'icons/favicon.svg'];
const LEFT_OUT = [
  '_headers',
  'robots.txt',
  'licenses.txt',
  'ocr/7.0.0/worker.min.js',
  '.well-known/security.txt',
  '_app/version.json',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'service-worker.js',
];

describe('what is kept for a start without a network', () => {
  const list = precacheList(
    IMMUTABLE,
    [...KEPT, ...ICONS, ...LEFT_OUT].map((path) => ({ path })),
  );

  it('is the page first, then every hashed file and the files that the page needs', () => {
    expect(list).toEqual([
      '/',
      ...IMMUTABLE.map(({ path }) => path),
      ...[...KEPT, ...ICONS].map((path) => `/${path}`),
    ]);
  });

  it('names each file once, however SvelteKit writes its path', () => {
    const twice = precacheList(
      [{ path: HASHED }, { path: HASHED.slice(1) }],
      [{ path: '/tt.js' }, { path: 'tt.js' }],
    );
    expect(twice).toEqual(['/', HASHED, '/tt.js']);
  });

  it('is in a cache of the build, also when no hashed file has changed', () => {
    expect(shellName('0.0.2-aaaaaaa')).toBe(`${SHELL_PREFIX}0.0.2-aaaaaaa`);
    expect(shellName('0.0.2-aaaaaaa')).not.toBe(shellName('0.0.2-bbbbbbb'));
  });

  it('is whole only while nothing is missing that the start needs', () => {
    expect(isWhole(list, [...list, '/more'])).toBe(true);
    const needed = list.filter((path) => path === '/' || /\.(?:js|css)$/.test(path));
    expect(needed).toEqual(
      expect.arrayContaining(['/', HASHED, '/tt.js', '/floor.js', '/base.css']),
    );
    expect(isWhole(list, needed)).toBe(true);
    for (const missing of needed)
      expect(
        isWhole(
          list,
          list.filter((path) => path !== missing),
        ),
        missing,
      ).toBe(false);
  });
});

describe('an answer to a file that is to be kept', () => {
  const answer = (type: string, more: Partial<Response> = {}): Response =>
    ({
      status: 200,
      redirected: false,
      headers: new Headers({ 'content-type': type }),
      ...more,
    }) as Response;

  it('is a page for the page, and never one for another file', () => {
    expect(isRightAnswer('/', answer('text/html; charset=utf-8'))).toBe(true);
    expect(isRightAnswer(HASHED, answer('text/javascript'))).toBe(true);
    // The server gives the page for every address that it has no file for.
    expect(isRightAnswer(HASHED, answer('text/html; charset=utf-8'))).toBe(false);
    expect(isRightAnswer(HASHED, answer('Text/HTML'))).toBe(false);
    expect(isRightAnswer('/', answer('text/plain'))).toBe(false);
  });

  it('is refused when it is an error, a part, or comes from another address', () => {
    for (const status of [204, 206, 304, 404, 500])
      expect(isRightAnswer(HASHED, answer('text/javascript', { status })), String(status)).toBe(
        false,
      );
    expect(isRightAnswer('/', answer('text/html', { redirected: true }))).toBe(false);
    const bare = { status: 200, redirected: false, headers: new Headers() } as Response;
    expect(isRightAnswer('/', bare)).toBe(false);
  });

  it('is the page of this build only when it says so', () => {
    const page = '<script>{ base: "", version: "0.0.2-aaaaaaa" };</script>';
    expect(isPageOf(page, '0.0.2-aaaaaaa')).toBe(true);
    expect(isPageOf(page, '0.0.2-bbbbbbb')).toBe(false);
    expect(isPageOf(page, '0.0.2-aaaaaa')).toBe(false);
  });
});

describe('who answers a request', () => {
  const kept = new Set(['/', HASHED, '/tt.js', '/icons/favicon.svg']);
  const ask = (path: string, mode: RequestMode = 'no-cors', method = 'GET'): string =>
    route(method, new URL(path, ORIGIN), mode, ORIGIN, kept);

  it.each(['/', '/g/x', '/i/x', '/g/x/settings', '/?a=1', '/g/x?of=a.b', '/apiary', '/new/'])(
    'gives the kept page for the address %s',
    (path) => expect(ask(path, 'navigate')).toBe('shell'),
  );

  it.each([
    '/api/health',
    '/api/',
    '/licenses.txt',
    '/.well-known/security.txt',
    '/.well-known/change-password',
    '/ocr/7.0.0/index.html',
    '/service-worker.js',
    '/index.html',
  ])('leaves the address %s to the browser', (path) => expect(ask(path, 'navigate')).toBe('pass'));

  it('gives a kept file from the cache, also one that is opened as a page', () => {
    for (const path of [HASHED, '/tt.js', '/tt.js?a']) expect(ask(path), path).toBe('cached');
    expect(ask('/icons/favicon.svg', 'navigate')).toBe('cached');
  });

  it('says itself which version loading again brings, unless the server is asked by name', () => {
    expect(ask('/_app/version.json')).toBe('version');
    expect(ask('/_app/version.json?server')).toBe('pass');
    expect(ask('/_app/version.json', 'navigate')).toBe('pass');
  });

  it('leaves everything else to the browser', () => {
    for (const path of [
      '/api/sync',
      '/api/me',
      '/service-worker.js',
      '/licenses.txt',
      '/.well-known/security.txt',
      '/_app/immutable/chunks/other.js',
      '/g/x',
    ])
      expect(ask(path, 'cors'), path).toBe('pass');
  });

  it('never answers what sends something, nor for another site', () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'get']) {
      expect(ask('/', 'navigate', method), method).toBe('pass');
      expect(ask('/tt.js', 'cors', method), method).toBe('pass');
    }
    for (const site of ['https://example.com', 'http://pitchkin.example.com'])
      for (const path of ['/', '/tt.js'])
        expect(route('GET', new URL(path, site), 'navigate', ORIGIN, kept)).toBe('pass');
  });

  it('never keeps an answer of the API, whatever the list says', () => {
    const wrong = new Set([...kept, '/api/me', '/api/a.js']);
    for (const path of wrong)
      if (path.startsWith('/api/'))
        for (const mode of ['cors', 'navigate'] as const)
          expect(route('GET', new URL(path, ORIGIN), mode, ORIGIN, wrong), path).toBe('pass');
  });
});
