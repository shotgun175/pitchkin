import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIResponse } from '@playwright/test';
import { newEntityId } from '@pitchkin/engine';
import { expect, test } from '../fixtures';
import { makeLogin, randomText } from '../people';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';
import { ROOT } from '../stack';

test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'the server is the same for every engine, so one is enough',
);

// Every header is written out here once more, and not read from the app: what the server makes of the rules in
// static/_headers is what counts.

const ALWAYS = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex, nofollow',
};
/** Those of every file. None may be kept without asking, not even a hashed one (HEADERS in config/csp.ts). */
const FILE = {
  ...ALWAYS,
  'cache-control': 'no-cache',
  'content-security-policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  'origin-agent-cluster': '?1',
  'permissions-policy':
    'accelerometer=(), autoplay=(), bluetooth=(), browsing-topics=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(self), geolocation=(), gyroscope=(), hid=(), identity-credentials-get=(), idle-detection=(), local-fonts=(), magnetometer=(), microphone=(), midi=(), otp-credentials=(), payment=(), picture-in-picture=(), publickey-credentials-create=(self), publickey-credentials-get=(self), screen-wake-lock=(), serial=(), storage-access=(), usb=(), window-management=(), xr-spatial-tracking=()',
};
const PAGE = { ...FILE, 'content-type': 'text/html; charset=utf-8' };
const SCRIPT = { ...FILE, 'content-type': 'text/javascript; charset=utf-8' };
const API = {
  ...ALWAYS,
  'cache-control': 'no-store',
  'content-security-policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; sandbox",
  'content-type': 'application/json; charset=utf-8',
};
const PROBLEM = { ...API, 'content-type': 'application/problem+json; charset=utf-8' };

/** What the server itself adds, about how it sends the answer. */
const SENDING = [
  ...['cf-cache-status', 'connection', 'content-encoding', 'content-length', 'date', 'etag'],
  ...['keep-alive', 'transfer-encoding'],
];

/** Every header that an answer has, one line for each, so that one that comes twice is there twice. */
const linesOf = (answer: APIResponse): string[] =>
  answer
    .headersArray()
    .map(({ name, value }) => [name.toLowerCase(), value] as const)
    .filter(([name]) => !SENDING.includes(name))
    .map(([name, value]) => `${name}: ${value}`)
    .sort();
const linesFrom = (headers: Record<string, string>): string[] =>
  Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .sort();

const FILES = [
  { path: '/', headers: PAGE },
  { path: '/no/such/path', headers: PAGE },
  {
    path: '/service-worker.js',
    headers: {
      ...SCRIPT,
      'content-security-policy':
        "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'",
    },
  },
  {
    path: '/.well-known/security.txt',
    headers: { ...FILE, 'content-type': 'text/plain; charset=utf-8' },
  },
  { path: '/api/health', headers: API },
];

for (const { path, headers } of FILES)
  test(`${path} has its headers and no other`, async ({ request }) => {
    const answer = await request.get(path);
    expect(answer.status()).toBe(200);
    expect(linesOf(answer)).toEqual(linesFrom(headers));
  });

test('a hashed file has its headers and no other', async ({ request }) => {
  const page = await (await request.get('/')).text();
  const [path = ''] = /\/_app\/immutable\/[\w./-]+\.js/.exec(page) ?? [];
  const answer = await request.get(path);
  expect(answer.status()).toBe(200);
  expect(linesOf(answer)).toEqual(linesFrom(SCRIPT));
});

test('a refusal of the API has its headers and no other', async ({ api, context }) => {
  const missing = await api(context, 'GET', '/api/nothing');
  expect(missing.status()).toBe(404);
  expect(linesOf(missing)).toEqual(linesFrom(PROBLEM));
  const nobody = await api(context, 'POST', '/api/sync', {});
  expect(nobody.status()).toBe(401);
  expect(linesOf(nobody)).toEqual(linesFrom(PROBLEM));
});

test('a sign-in sets one cookie that no script can read', async ({ api, context, invite }) => {
  const email = `person-${randomText(9).toLowerCase()}@example.com`;
  const idToken = await makeLogin(email, randomText(18));
  const { id, secret } = await invite();
  const signup = { invite: { id, secret }, idToken, displayName: 'Robin', locale: 'en' };
  for (const [path, body] of [
    ['/api/auth/signup', signup],
    ['/api/auth/signin', { idToken, locale: 'en' }],
  ] as const) {
    const answer = await api(context, 'POST', path, body);
    expect(answer.status(), path).toBe(200);
    const [cookie, ...rest] = linesOf(answer).filter((line) => line.startsWith('set-cookie: '));
    // On this computer, without https, the name lacks "__Host-" and the cookie "Secure".
    expect(cookie, path).toMatch(
      /^set-cookie: pk_s=[\w-]{22}\.[\w-]{43}; Path=\/; Max-Age=7776000; HttpOnly; SameSite=Strict$/,
    );
    expect(rest, path).toEqual([]);
  }
});

test('the question for a passkey sets one cookie for five minutes', async ({ api, context }) => {
  const answer = await api(context, 'POST', '/api/auth/passkey/options', { purpose: 'signin' });
  expect(answer.status()).toBe(200);
  const cookies = linesOf(answer).filter((line) => line.startsWith('set-cookie: '));
  expect(cookies).toEqual([
    expect.stringMatching(
      /^set-cookie: pk_c=[\w-]+\.[\w-]+\.[\w-]+; Path=\/; Max-Age=300; HttpOnly; SameSite=Strict$/,
    ),
  ]);
});

test('every address of the app gets the page that was built, byte for byte', async ({
  request,
  account,
  group,
  invite,
}) => {
  // So nobody can tell from the page whether a group or an invite exists.
  const built = readFileSync(join(ROOT, 'apps', 'web', 'build', 'index.html'));
  const trip = await group(await account('Robin'), { name: 'Trip', seats: [] });
  const real = [`/g/${trip.id}`, `/i/${(await invite()).id}`];
  for (const path of ['/', `/g/${newEntityId(clock, rng)}`, `/i/${randomText(16)}`, ...real]) {
    const answer = await request.get(path);
    expect(answer.status(), path).toBe(200);
    expect(linesOf(answer), path).toEqual(linesFrom(PAGE));
    expect(built.equals(await answer.body()), path).toBe(true);
  }
});
