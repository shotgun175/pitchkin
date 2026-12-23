import { env } from 'cloudflare:workers';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firebaseTokens, googleKeys } from '../../src/auth/firebase';
import { overrideDeps } from '../../src/deps';
import { parseConfig, type Config } from '../../src/env';
import { pinEnvironment } from '../../src/mw/envpin';
import type { Db } from '../../src/ports/db';
import { dumpAll } from '../helpers/db';
import { memoryLogger } from '../helpers/fakes';
import { call, ORIGIN, problemOf } from '../helpers/request';
import {
  claims,
  emulatorToken,
  fakePasswords,
  JWKS,
  keyLookups,
  localKeys,
  makeLink,
  makeToken,
  NOW_S,
  part,
  withTokens,
  type Claims,
} from '../helpers/tokens';
import { makeAccount } from '../helpers/world';

const google = fakePasswords(TEST_EPOCH - 1_000);
let log = memoryLogger();
beforeEach(() => {
  log = memoryLogger();
  withTokens({ log, clock: testClock(TEST_EPOCH), passwords: google });
  keyLookups.n = 0;
});
afterEach(() => overrideDeps(null));

await makeLink(await makeAccount());

/** Signs in with a token and gives the status and the code. */
const signIn = async (idToken: string): Promise<unknown[]> =>
  problemOf(await call('/api/auth/signin', { method: 'POST', body: { idToken, locale: 'en' } }));

const REFUSED = [401, 'token_invalid'];

/** A token with a header of its own and no signature worth the name. */
const forged = (header: Claims): string => `${part(header)}.${part(claims())}.${'A'.repeat(342)}`;

/** A token signed by a secret that is public: the well-known mistake of a verifier that takes HS256. */
async function hmacToken(): Promise<string> {
  const body = `${part({ alg: 'HS256', typ: 'JWT', kid: 'key-1' })}.${part(claims())}`;
  const secret = new TextEncoder().encode(JSON.stringify(JWKS.keys[0]));
  const algorithm = { name: 'HMAC', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('raw', secret, algorithm, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  const text = btoa(String.fromCharCode(...new Uint8Array(signature)));
  return `${body}.${text.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`;
}

/** Changes one character in the middle of a token's part. */
async function spoiled(which: 0 | 1 | 2): Promise<string> {
  const parts = (await makeToken()).split('.');
  const text = parts[which] as string;
  const at = Math.floor(text.length / 2);
  parts[which] = `${text.slice(0, at)}${text[at] === 'A' ? 'B' : 'A'}${text.slice(at + 1)}`;
  return parts.join('.');
}

const BAD: [string, () => Promise<string> | string][] = [
  ['alg none, unsigned, naming another project', () => emulatorToken({ aud: 'pitchkin-staging' })],
  ['alg none with a signature', () => forged({ alg: 'none', typ: 'JWT' })],
  ['HS256', hmacToken],
  ['RS384', () => forged({ alg: 'RS384', typ: 'JWT', kid: 'key-1' })],
  ['an unknown kid', () => makeToken({}, { kid: 'key-2' })],
  ['the signature of another key', () => makeToken({}, { by: 'stranger' })],
  ['a changed header', () => spoiled(0)],
  ['changed claims', () => spoiled(1)],
  ['a changed signature', () => spoiled(2)],
  ['expired this second', () => makeToken({ exp: NOW_S })],
  ['no exp', () => makeToken({ exp: undefined })],
  ['iat 61 seconds ahead', () => makeToken({ iat: NOW_S + 61 })],
  ['auth_time 61 seconds ahead', () => makeToken({ auth_time: NOW_S + 61 })],
  ['no iat', () => makeToken({ iat: undefined })],
  ['no auth_time', () => makeToken({ auth_time: undefined })],
  ['a text for auth_time', () => makeToken({ auth_time: String(NOW_S) })],
  ['an auth_time 301 seconds old', () => makeToken({ auth_time: NOW_S - 301 })],
  ['another aud', () => makeToken({ aud: 'pitchkin-b49c1' })],
  ['a list for aud', () => makeToken({ aud: ['demo-pitchkin', 'other'] })],
  ['another iss', () => makeToken({ iss: 'https://securetoken.google.com/pitchkin-b49c1' })],
  ['an empty sub', () => makeToken({ sub: '' })],
  ['no sub', () => makeToken({ sub: undefined })],
  ['a sub of 129 characters', () => makeToken({ sub: 'a'.repeat(129) })],
  ['another provider', () => makeToken({ firebase: { sign_in_provider: 'google.com' } })],
  ['no provider', () => makeToken({ firebase: undefined })],
  ['no email', () => makeToken({ email: undefined })],
  ['an empty email', () => makeToken({ email: '' })],
  ['two parts', () => 'a.b'],
  ['four parts', async () => `${await makeToken()}.x`],
  ['no JSON', () => 'aaa.bbb.ccc'],
];

describe('an ID token', () => {
  it.each(BAD)('with %s is refused', async (_, make) => {
    const before = await dumpAll();
    expect(await signIn(await make())).toEqual(REFUSED);
    expect(await dumpAll()).toEqual(before);
    expect(google.asked).toEqual([]);
  });

  it('that is good signs in, up to every limit', async () => {
    for (const changes of [
      {},
      { iat: NOW_S + 60 },
      { auth_time: NOW_S + 60 },
      { auth_time: NOW_S - 300 },
      { exp: NOW_S + 1 },
    ])
      expect(await signIn(await makeToken(changes)), JSON.stringify(changes)).toEqual([200, null]);
    google.asked.length = 0;
  });

  it('is measured in whole seconds', async () => {
    withTokens({ log, clock: testClock(TEST_EPOCH + 999), passwords: google });
    expect(await signIn(await makeToken({ auth_time: NOW_S - 300 }))).toEqual([200, null]);
    google.asked.length = 0;
  });

  it('is refused by its size and its parts before any key is looked up', async () => {
    // A verifier that works, so that nothing but the rule itself refuses.
    const verifier = firebaseTokens(await pinned({}), localKeys);
    expect(await verifier.verify(await makeToken(), TEST_EPOCH)).not.toBeNull();
    const short = await makeToken({ note: 'x'.repeat(2_000) });
    expect(await verifier.verify(short, TEST_EPOCH)).not.toBeNull();
    expect(keyLookups.n).toBe(2);
    keyLookups.n = 0;
    const long = await makeToken({ note: 'x'.repeat(4_096) });
    expect(long.length).toBeGreaterThan(4_096);
    // Few characters, many bytes.
    const wide = `${await makeToken()}${'\u{4e00}'.repeat(1_200)}`;
    expect(wide.length).toBeLessThan(4_096);
    for (const token of [long, wide, 'a.b', 'a.b.c.d', '', forged({ alg: 'HS256', kid: 'key-1' })])
      expect(await verifier.verify(token, TEST_EPOCH)).toBeNull();
    expect(keyLookups.n).toBe(0);
    expect(await signIn(wide)).toEqual(REFUSED);
    // The schema stops a longer text before anything reads it.
    expect((await signIn(long)).slice(0, 2)).toEqual([400, 'invalid']);
  });

  it('is refused with any other algorithm, also when its signature is good', async () => {
    const asked: unknown[] = [];
    // Google's keys name their algorithm; without a name, only the verifier's own rule is left.
    const nameless = { ...JWKS.keys[0], alg: undefined };
    const keys = createLocalJWKSet({ keys: [nameless] } as unknown as JSONWebKeySet);
    const verifier = firebaseTokens(await pinned({}), (header, token) => {
      asked.push(header?.alg);
      return keys(header, token);
    });
    expect(await verifier.verify(await makeToken(), TEST_EPOCH)).not.toBeNull();
    for (const alg of ['RS384', 'RS512', 'PS256']) {
      const token = await makeToken({}, { alg });
      // The signature is good: the same token passes where its algorithm is allowed.
      const rules = { algorithms: [alg], currentDate: new Date(TEST_EPOCH) };
      expect((await jwtVerify(token, keys, rules)).protectedHeader.alg).toBe(alg);
      expect(await verifier.verify(token, TEST_EPOCH), alg).toBeNull();
    }
    expect(asked).toEqual(['RS256']);
  });

  it('counts each refusal and never reaches the log', async () => {
    const usage = { add: vi.fn(), flushDue: () => false };
    withTokens({ log, clock: testClock(TEST_EPOCH), usage: usage as never });
    const token = await makeToken({ exp: NOW_S });
    await signIn(token);
    expect(usage.add).toHaveBeenCalledWith('signin_fail', 1);
    const lines = JSON.stringify([log.requests, log.errors]);
    expect(lines).not.toContain(token.slice(0, 20));
    expect(lines).not.toContain('example.com');
  });
});

/** The settings of the tests with some changed, and a verifier that knows the ledger agrees with them. */
async function pinned(changes: Partial<Config>): Promise<Config> {
  const config = { ...parseConfig(env), firebaseApiKey: 'k', ...changes };
  const meta = {
    environment: config.environment,
    firebase_issuer: `https://securetoken.google.com/${config.firebaseProjectId}`,
    app_origin: ORIGIN,
    schema_version: '1',
  };
  const rows = Object.entries(meta).map(([key, value]) => ({ key, value }));
  const db = { all: () => Promise.resolve(rows) } as unknown as Db;
  expect(await pinEnvironment({ env: config, db } as never)).toBe(true);
  return config;
}

describe('a token of the local emulator', () => {
  it('is taken where all four conditions hold', async () => {
    const config = await pinned({});
    const token = await firebaseTokens(config, localKeys).verify(emulatorToken(), TEST_EPOCH);
    expect(token).toMatchObject({
      sub: 'login-ana',
      email: 'ana@example.com',
      emailVerified: true,
    });
    expect(await signIn(emulatorToken())).toEqual([200, null]);
    google.asked.length = 0;
  });

  it('meets every other check there too', async () => {
    const verifier = firebaseTokens(await pinned({}), localKeys);
    for (const changes of [
      { exp: NOW_S },
      { iss: 'https://securetoken.google.com/demo-other' },
      { aud: 'demo-other' },
      { sub: '' },
      { iat: NOW_S + 61 },
      { firebase: { sign_in_provider: 'custom' } },
      { email: undefined },
    ])
      expect(await verifier.verify(emulatorToken(changes), TEST_EPOCH)).toBeNull();
  });

  it.each([
    ['staging', 'demo-pitchkin'],
    ['prod', 'demo-pitchkin'],
    ['dev', 'pitchkin-staging'],
    ['staging', 'pitchkin-staging'],
    ['prod', 'pitchkin-b49c1'],
  ])('is refused in %s with the project %s', async (environment, firebaseProjectId) => {
    const config = await pinned({ environment, firebaseProjectId });
    const token = emulatorToken({
      iss: `https://securetoken.google.com/${firebaseProjectId}`,
      aud: firebaseProjectId,
    });
    expect(await firebaseTokens(config, localKeys).verify(token, TEST_EPOCH)).toBeNull();
  });

  it('is refused before the ledger was found to be the one of these settings', async () => {
    const verifier = firebaseTokens({ ...parseConfig(env) }, localKeys);
    expect(await verifier.verify(emulatorToken(), TEST_EPOCH)).toBeNull();
    expect(await verifier.verify(await makeToken(), TEST_EPOCH)).toBeNull();
  });

  it.each(['staging', 'prod'])('is 401 from the whole Worker in %s', async (environment) => {
    const project = `pitchkin-${environment}`;
    const set = (values: Record<string, string>): Promise<unknown> =>
      env.LEDGER.prepare(
        'INSERT INTO meta (key, value) SELECT key, value FROM json_each(?1) WHERE true ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      )
        .bind(JSON.stringify(values))
        .run();
    const issuer = `https://securetoken.google.com/${project}`;
    await set({ environment, firebase_issuer: issuer });
    try {
      withTokens({
        log,
        clock: testClock(TEST_EPOCH),
        passwords: google,
        env: { ...parseConfig(env), environment, firebaseProjectId: project, firebaseApiKey: 'k' },
      });
      expect(await signIn(emulatorToken({ iss: issuer, aud: project }))).toEqual(REFUSED);
      // The same claims with a signature are a good login that has no account.
      const signed = await makeToken({ iss: issuer, aud: project });
      expect(await signIn(signed)).toEqual([403, 'no_account']);
    } finally {
      await set({
        environment: 'dev',
        firebase_issuer: 'https://securetoken.google.com/demo-pitchkin',
      });
    }
  });
});

describe("Google's keys", () => {
  it('are asked for once, and an unknown key asks again at most every 30 seconds', async () => {
    const asked: string[] = [];
    vi.useFakeTimers({ toFake: ['Date'], now: TEST_EPOCH });
    const send = (url: string): Promise<Response> => {
      asked.push(url);
      return Promise.resolve(Response.json(JWKS));
    };
    try {
      const settings = await pinned({});
      // Each request makes a verifier of its own; the keys are those of the isolate.
      const verifier = {
        verify: (token: string, now: number) =>
          firebaseTokens(settings, googleKeys(send)).verify(token, now),
      };
      const good = await makeToken();
      const unknown = await makeToken({}, { kid: 'key-2' });
      expect(await verifier.verify(good, TEST_EPOCH)).not.toBeNull();
      expect(await verifier.verify(good, TEST_EPOCH)).not.toBeNull();
      expect(asked).toEqual([
        expect.stringMatching(
          /^https:\/\/www\.googleapis\.com\/service_accounts\/v1\/jwk\/securetoken@/,
        ),
      ]);
      vi.setSystemTime(TEST_EPOCH + 29_000);
      expect(await verifier.verify(unknown, TEST_EPOCH)).toBeNull();
      expect(asked).toHaveLength(1);
      vi.setSystemTime(TEST_EPOCH + 31_000);
      expect(await verifier.verify(unknown, TEST_EPOCH)).toBeNull();
      expect(asked).toHaveLength(2);
      vi.setSystemTime(TEST_EPOCH + 31_000 + 21_599_000);
      expect(await verifier.verify(good, TEST_EPOCH)).not.toBeNull();
      expect(asked).toHaveLength(2);
      vi.setSystemTime(TEST_EPOCH + 31_000 + 21_601_000);
      expect(await verifier.verify(good, TEST_EPOCH)).not.toBeNull();
      expect(asked).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
