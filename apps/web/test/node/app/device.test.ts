import { describe, expect, it } from 'vitest';
import { deviceName } from '../../../src/lib/app/device';
import { isLabel } from '../../../src/lib/auth/names';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15';
const CHROME = (system: string): string =>
  `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36`;

describe('the name of a device', () => {
  it.each([
    ['iPhone', IPHONE, 5],
    ['iPad', MAC, 5],
    ['Mac', MAC, 0],
    ['Android', CHROME('Linux; Android 10; K'), 5],
    ['Windows', CHROME('Windows NT 10.0; Win64; x64'), 0],
    ['Chromebook', CHROME('X11; CrOS x86_64 14541.0.0'), 0],
    [null, CHROME('X11; Linux x86_64'), 0],
  ])('is %s', (name, userAgent, maxTouchPoints) => {
    expect(deviceName({ userAgent, maxTouchPoints })).toBe(name);
    // The server takes it as the name of a passkey.
    if (name !== null) expect(isLabel(name)).toBe(true);
  });
});
