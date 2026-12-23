import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { clearSessionCookie, readSessionCookie, sessionCookie } from '../../src/auth/cookies';
import { parseConfig } from '../../src/env';

const DEV = parseConfig(env);
const PROD = { ...DEV, environment: 'prod' };
const ID = 'AbCdEfGhIjKlMnOpQrStUv';
const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE';

/** The first pair of a Set-Cookie value, and its attributes. */
function parts(cookie: string): { pair: string; attributes: string[] } {
  const [pair = '', ...attributes] = cookie.split('; ');
  return { pair, attributes: attributes.sort() };
}

/** A request with a Cookie header. */
const sent = (cookie: string): Request =>
  new Request('http://localhost:5173/', { headers: { cookie } });

describe('the session cookie', () => {
  it('is bound to its host, secure, unseen by scripts and strict', () => {
    expect(parts(sessionCookie(PROD, ID, SECRET))).toEqual({
      pair: `__Host-pk_s=${ID}.${SECRET}`,
      attributes: ['HttpOnly', 'Max-Age=7776000', 'Path=/', 'SameSite=Strict', 'Secure'],
    });
    expect(sessionCookie({ ...DEV, environment: 'staging' }, ID, SECRET)).toBe(
      sessionCookie(PROD, ID, SECRET),
    );
  });

  it('has a plain name in dev, where there is no https', () => {
    expect(parts(sessionCookie(DEV, ID, SECRET))).toEqual({
      pair: `pk_s=${ID}.${SECRET}`,
      attributes: ['HttpOnly', 'Max-Age=7776000', 'Path=/', 'SameSite=Strict'],
    });
  });

  it('is cleared with the same attributes', () => {
    expect(parts(clearSessionCookie(PROD))).toEqual({
      pair: '__Host-pk_s=',
      attributes: ['HttpOnly', 'Max-Age=0', 'Path=/', 'SameSite=Strict', 'Secure'],
    });
    expect(parts(clearSessionCookie(DEV)).pair).toBe('pk_s=');
  });

  it('is read by the name of the environment only', () => {
    const value = { id: ID, secret: SECRET };
    expect(readSessionCookie(PROD, sent(`a=1; __Host-pk_s=${ID}.${SECRET}; b=2`))).toEqual(value);
    expect(readSessionCookie(DEV, sent(`pk_s=${ID}.${SECRET}`))).toEqual(value);
    // Anyone on a sibling host could set the plain name.
    expect(readSessionCookie(PROD, sent(`pk_s=${ID}.${SECRET}`))).toBeNull();
    expect(readSessionCookie(DEV, sent(`__Host-pk_s=${ID}.${SECRET}`))).toBeNull();
    expect(readSessionCookie(DEV, new Request('http://localhost:5173/'))).toBeNull();
  });

  it.each([
    '',
    'x',
    ID,
    `${ID}.`,
    `.${SECRET}`,
    `${ID}.${SECRET}x`,
    `${ID}x.${SECRET}`,
    `${ID}.${SECRET.slice(1)}`,
    `${ID}.${SECRET.replace('A', '+')}`,
    `${ID}.${SECRET}.${SECRET}`,
  ])('counts the malformed value %s as none', (value) => {
    expect(readSessionCookie(DEV, sent(`pk_s=${value}`))).toBeNull();
  });
});
