import { env } from 'cloudflare:workers';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { jwtVerify, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { openChallenge, sealChallenge, type Challenge } from '../../src/auth/challenge-cookie';
import { clearChallengeCookie, readChallengeCookie } from '../../src/auth/cookies';
import { serverSubkey } from '../../src/auth/keys';
import { parseConfig } from '../../src/env';
import { requestTo } from '../helpers/request';
import { part } from '../helpers/tokens';

const config = parseConfig(env);
const online = { ...config, environment: 'prod' };
const CHALLENGE: Challenge = { c: 'abc_-9', p: 'add', d: 'device', a: 'account', i: null };

/** The value of a Set-Cookie line. */
const valueOf = (line: string): string => line.slice(line.indexOf('=') + 1).split(';')[0] ?? '';
const sealed = valueOf(await sealChallenge(config, CHALLENGE, TEST_EPOCH));

/** A cookie signed with the right key and other contents. */
async function signed(claims: Record<string, unknown>, exp = true, alg = 'HS256'): Promise<string> {
  const jwt = new SignJWT(claims).setProtectedHeader({ alg });
  if (exp) jwt.setExpirationTime(Math.floor(TEST_EPOCH / 1_000) + 300);
  return jwt.sign(await serverSubkey(config.serverKey, 'challenge'));
}

describe('the challenge cookie', () => {
  it('opens to what was sealed, for 5 minutes to the second', async () => {
    expect(await openChallenge(config, sealed, TEST_EPOCH)).toEqual(CHALLENGE);
    expect(await openChallenge(config, sealed, TEST_EPOCH + 299_999)).toEqual(CHALLENGE);
    expect(await openChallenge(config, sealed, TEST_EPOCH + 300_000)).toBeNull();
    expect(await openChallenge(config, sealed, TEST_EPOCH + 301_000)).toBeNull();
  });

  it('has the attributes of the session cookie and lasts 5 minutes', async () => {
    expect((await sealChallenge(config, CHALLENGE, TEST_EPOCH)).split('; ').slice(1)).toEqual([
      'Path=/',
      'Max-Age=300',
      'HttpOnly',
      'SameSite=Strict',
    ]);
    const line = await sealChallenge(online, CHALLENGE, TEST_EPOCH);
    expect(line).toMatch(
      /^__Host-pk_c=[\w.-]+; Path=\/; Max-Age=300; Secure; HttpOnly; SameSite=Strict$/,
    );
    expect(clearChallengeCookie(online)).toBe(
      '__Host-pk_c=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict',
    );
  });

  it('is read by its exact name alone', () => {
    const read = (cookie: string): string | null =>
      readChallengeCookie(online, requestTo('/', { headers: { cookie } }));
    expect(read(`a=b;\t __Host-pk_c=${sealed} ; c=d`)).toBe(sealed);
    // A sibling host may set names that only look like it. A header holds bytes, so the first of
    // these characters is written as UTF-8 would send it.
    for (const space of ['\u00e2\u0080\u0080', '\u00a0'])
      expect(read(`${space}__Host-pk_c=${sealed}`)).toBeNull();
    for (const name of ['pk_c', '__host-pk_c', '__Host-pk_s', '__Host-pk_cc'])
      expect(read(`${name}=${sealed}`)).toBeNull();
    expect(read('')).toBeNull();
  });

  it('is refused when it is missing, changed, unsigned or signed with another key', async () => {
    const open = (value: string | null): Promise<Challenge | null> =>
      openChallenge(config, value, TEST_EPOCH);
    const [header = '', body = '', signature = ''] = sealed.split('.');
    for (const text of [header, body, signature]) {
      const at = Math.floor(text.length / 2);
      const bad = `${text.slice(0, at)}${text[at] === 'A' ? 'B' : 'A'}${text.slice(at + 1)}`;
      expect(await open(sealed.replace(text, bad))).toBeNull();
    }
    expect(await open(`${part({ alg: 'none' })}.${body}.`)).toBeNull();
    expect(await open(`${part({ alg: 'none' })}.${body}.${signature}`)).toBeNull();
    expect(await open(`${part({ alg: 'HS512' })}.${body}.${signature}`)).toBeNull();
    for (const value of [null, '', 'a.b.c', body]) expect(await open(value)).toBeNull();
    const other = { ...config, serverKey: 'A'.repeat(43) };
    expect(await openChallenge(other, sealed, TEST_EPOCH)).toBeNull();
    const email = await new SignJWT({ ...CHALLENGE })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('5m')
      .sign(await serverSubkey(config.serverKey, 'email'));
    expect(await open(email)).toBeNull();
  });

  it('is refused with any other algorithm, also when its signature is good', async () => {
    for (const alg of ['HS384', 'HS512']) {
      const value = await signed({ ...CHALLENGE }, true, alg);
      const key = await serverSubkey(config.serverKey, 'challenge');
      const rules = { algorithms: [alg], currentDate: new Date(TEST_EPOCH) };
      expect((await jwtVerify(value, key, rules)).payload).toMatchObject(CHALLENGE);
      expect(await openChallenge(config, value, TEST_EPOCH), alg).toBeNull();
    }
  });

  it('is refused when what it holds is not a challenge that ends', async () => {
    const open = async (claims: Record<string, unknown>, exp = true): Promise<unknown> =>
      openChallenge(config, await signed(claims, exp), TEST_EPOCH);
    expect(await open({ ...CHALLENGE })).toEqual(CHALLENGE);
    expect(await open({ ...CHALLENGE }, false)).toBeNull();
    for (const wrong of [
      { c: 1 },
      { c: '' },
      { p: 'other' },
      { d: 1 },
      { a: undefined },
      { i: {} },
    ])
      expect(await open({ ...CHALLENGE, ...wrong })).toBeNull();
  });
});
