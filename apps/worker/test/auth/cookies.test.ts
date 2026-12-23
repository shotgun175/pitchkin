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

  it('is read past spaces and tabs, as a browser sends them', () => {
    const value = { id: ID, secret: SECRET };
    expect(readSessionCookie(PROD, sent(`a=1; \t __Host-pk_s=${ID}.${SECRET}`))).toEqual(value);
  });

  // A browser takes such a name for an ordinary one, so a sibling host may set it for this one.
  it.each(['\u{2000}', '\u{a0}', '\u{3000}', '\u{feff}'])(
    'is not a cookie whose name starts with the space %j',
    (space) => {
      const evil = `${space}__Host-pk_s=${ID.toLowerCase()}.${SECRET}`;
      const real = `__Host-pk_s=${ID}.${SECRET}`;
      expect(readSessionCookie(PROD, sent(evil))).toBeNull();
      expect(readSessionCookie(PROD, sent(`a=1; ${evil}`))).toBeNull();
      const value = { id: ID, secret: SECRET };
      expect(readSessionCookie(PROD, sent(`${evil}; ${real}`))).toEqual(value);
      expect(readSessionCookie(PROD, sent(`${real}; ${evil}`))).toEqual(value);
    },
  );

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
  ])('tells the malformed value %s from no cookie', (value) => {
    expect(readSessionCookie(DEV, sent(`pk_s=${value}`))).toBe('malformed');
  });

  it('goes by the first cookie of its name', () => {
    const [good, bad] = [`pk_s=${ID}.${SECRET}`, 'pk_s=nonsense'];
    expect(readSessionCookie(DEV, sent(`a=1; ${bad}; ${good}`))).toBe('malformed');
    expect(readSessionCookie(DEV, sent(`a=1; ${good}; ${bad}`))).toEqual({
      id: ID,
      secret: SECRET,
    });
    expect(readSessionCookie(DEV, sent('a=1; pk_sx=nonsense; pk_c=2'))).toBeNull();
  });
});
