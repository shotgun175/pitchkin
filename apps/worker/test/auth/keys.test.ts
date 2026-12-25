import { createHash, hkdfSync } from 'node:crypto';
import { env } from 'cloudflare:workers';
import { seededRng } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { deviceAlias, deviceTag } from '../../src/auth/alias';
import { sameBytes, serverSubkey, sha256 } from '../../src/auth/keys';
import { deviceLabel } from '../../src/auth/label';
import { newDevice, newSecret } from '../../src/auth/mint';
import { fromB64url, toB64url } from '../../src/ports/b64';

const KEY = toB64url(new Uint8Array(32).fill(7));

describe('base64url', () => {
  it('writes and reads bytes of every length without padding', () => {
    const rng = seededRng(1);
    for (let length = 0; length < 70; length += 1) {
      const bytes = rng.fill(new Uint8Array(length));
      const text = toB64url(bytes);
      expect(text).toBe(Buffer.from(bytes).toString('base64url'));
      expect(fromB64url(text)).toEqual(bytes);
    }
    expect(toB64url(new Uint8Array([0xfb, 0xff]))).toBe('-_8');
  });

  it.each(['a', 'ab=', 'ab==', 'a+b/', 'a b', 'ab\n', 'abcde', '\u{e9}bcd', 'AB'])(
    'throws a TypeError for %j',
    (text) => {
      // "AB" has bits past the last byte that are not zero, so two texts would mean the same bytes.
      expect(() => fromB64url(text)).toThrow(TypeError);
    },
  );
});

describe('serverSubkey', () => {
  it('gives a different key for each purpose, as HKDF defines it', async () => {
    const purposes = ['challenge', 'email', 'topic'] as const;
    const keys = await Promise.all(purposes.map((purpose) => serverSubkey(KEY, purpose)));
    expect(new Set(keys.map(toB64url)).size).toBe(3);
    keys.forEach((key, index) => {
      const info = `pitchkin:v1:${purposes[index]}`;
      const expected = hkdfSync('sha256', new Uint8Array(32).fill(7), new Uint8Array(0), info, 32);
      expect(key).toEqual(new Uint8Array(expected));
    });
    expect(await serverSubkey(env.SERVER_KEY, 'email')).not.toEqual(keys[1]);
  });

  it.each([31, 33, 0, 16])('refuses a server key of %i bytes', async (length) => {
    await expect(serverSubkey(toB64url(new Uint8Array(length)), 'email')).rejects.toThrow(
      RangeError,
    );
  });
});

describe('hashes', () => {
  it('hash text and bytes alike, and compare by every byte', async () => {
    const expected = new Uint8Array(createHash('sha256').update('abc').digest());
    expect(await sha256('abc')).toEqual(expected);
    expect(await sha256(new TextEncoder().encode('abc'))).toEqual(expected);
    expect(sameBytes(expected, expected.slice())).toBe(true);
    for (const at of [0, 31]) {
      const other = expected.slice();
      other[at] = (other[at] ?? 0) ^ 1;
      expect(sameBytes(expected, other)).toBe(false);
    }
    expect(sameBytes(expected, expected.subarray(0, 31))).toBe(false);
    expect(sameBytes(new Uint8Array(0), expected)).toBe(false);
  });
});

describe('new devices', () => {
  it('get an id of 128 bits and a secret of 256, stored as its hash', async () => {
    const rng = seededRng(2);
    const device = await newDevice(rng);
    expect(device.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(device.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(device.hash).toEqual(await sha256(device.secret));
    const again = await newSecret(rng);
    expect(again.secret).not.toBe(device.secret);
    expect(again.hash).toEqual(await sha256(again.secret));
  });
});

describe('aliases', () => {
  const GROUP = '0199f2a0-0000-7000-8000-0000000000aa';
  const DEVICE = 'AbCdEfGhIjKlMnOpQrStUv';
  const first16 = (text: string): string =>
    createHash('sha256').update(text).digest('base64url').slice(0, 16);

  it('show a device differently in each group, and to itself', async () => {
    expect(await deviceAlias(GROUP, DEVICE)).toBe(first16(`${GROUP}:${DEVICE}`));
    expect(await deviceTag(DEVICE)).toBe(first16(`me:${DEVICE}`));
    expect(await deviceAlias(GROUP.replace('aa', 'ab'), DEVICE)).not.toBe(
      await deviceAlias(GROUP, DEVICE),
    );
  });
});

describe('deviceLabel', () => {
  const WEBKIT = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
  const BLINK = 'AppleWebKit/537.36 (KHTML, like Gecko)';
  const IPHONE = `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${WEBKIT}`;
  const WINDOWS = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${BLINK}`;
  it.each([
    [`${IPHONE} Version/26.1 Mobile/15E148 Safari/604.1`, 'Safari on iPhone'],
    // The app on the Home Screen names no browser.
    [`${IPHONE} Mobile/15E148`, 'Safari on iPhone'],
    [`${IPHONE} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`, 'Chrome on iPhone'],
    [
      `Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) ${WEBKIT} FxiOS/145.0 Mobile/15E148 Safari/605.1.15`,
      'Firefox on iPad',
    ],
    [
      `Mozilla/5.0 (Linux; Android 16; K) ${BLINK} Chrome/143.0.0.0 Mobile Safari/537.36`,
      'Chrome on Android',
    ],
    [
      `Mozilla/5.0 (Linux; Android 16; K) ${BLINK} SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`,
      'Samsung Internet on Android',
    ],
    [`${WINDOWS} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`, 'Edge on Windows'],
    [`${WINDOWS} Chrome/143.0.0.0 Safari/537.36`, 'Chrome on Windows'],
    [
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT} Version/26.1 Safari/605.1.15`,
      'Safari on Mac',
    ],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0', 'Firefox on Linux'],
    [`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${BLINK} Chrome/143.0.0.0`, 'Chrome on ChromeOS'],
    // Only the first 512 characters are read, so a long header costs no more than a short one.
    [`${'x'.repeat(512)} ${IPHONE}`, 'Browser'],
    [`${IPHONE.padEnd(511)} CriOS/143`, 'Safari on iPhone'],
    ['SENTINEL/1.2', 'Browser'],
    ['', 'Browser'],
    [null, 'Browser'],
  ])('calls %s by its family', (agent, label) => {
    expect(deviceLabel(agent)).toBe(label);
    expect(deviceLabel(agent)).not.toMatch(/\d|SENTINEL/);
  });
});
