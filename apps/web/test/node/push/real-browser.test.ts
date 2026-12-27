import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isInstalled } from '../../../src/lib/app/device';
import { realBrowser } from '../../../src/lib/push/browser';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/140.0';

/** Makes a browser: its phone, how the app was opened, and its service worker. */
function browser(
  userAgent: string,
  how: 'tab' | 'installed' | 'standalone',
  ready: Promise<unknown> = new Promise(() => undefined),
  shown: { close: () => void }[] | null = [],
): void {
  const registration = shown === null ? {} : { getNotifications: () => Promise.resolve(shown) };
  vi.stubGlobal('navigator', {
    userAgent,
    maxTouchPoints: 5,
    // Safari alone has this, and has it in a tab as well.
    ...(userAgent === IPHONE ? { standalone: how === 'standalone' } : {}),
    serviceWorker: { ready, getRegistrations: () => Promise.resolve([registration]) },
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: how === 'installed' && query === '(display-mode: standalone)',
  }));
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the browser that the app runs in', () => {
  it.each([
    ['a tab on an iPhone', IPHONE, 'tab', true, false],
    ['the installed app on an iPhone', IPHONE, 'installed', false, true],
    ['the installed app on an older iPhone', IPHONE, 'standalone', false, true],
    ['a tab on an Android phone', ANDROID, 'tab', false, false],
    ['the installed app on an Android phone', ANDROID, 'installed', false, true],
  ] as const)('knows %s', (_what, userAgent, how, isAppleTab, isApp) => {
    browser(userAgent, how);
    expect(realBrowser.isAppleTab()).toBe(isAppleTab);
    expect(isInstalled()).toBe(isApp);
  });

  it('gives the subscriptions of the worker as soon as that is there', async () => {
    const pushManager = {};
    browser(ANDROID, 'tab', Promise.resolve({ pushManager }));
    expect(await realBrowser.manager()).toBe(pushManager);
  });

  it('has no notices to close where the browser cannot show any', async () => {
    // As the WebKit of the end-to-end tests when it plays a phone.
    browser(IPHONE, 'tab', undefined, null);
    await expect(realBrowser.clear()).resolves.toBeUndefined();
  });

  it('gives none when no worker comes in time, or never can', async () => {
    browser(ANDROID, 'tab');
    const none = realBrowser.manager();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await none).toBeNull();
    browser(ANDROID, 'tab', Promise.reject(new Error('no')));
    expect(await realBrowser.manager()).toBeNull();
  });

  it.each([
    ['everything', { PushManager: class {}, Notification: { permission: 'denied' } }, 'denied'],
    ['no push', { PushManager: undefined, Notification: { permission: 'denied' } }, null],
    ['no notices', { PushManager: class {}, Notification: undefined }, null],
  ])('says what the person allows where there is %s', (_what, globals, expected) => {
    browser(ANDROID, 'tab');
    for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
    expect(realBrowser.permission()).toBe(expected);
    vi.stubGlobal('navigator', { userAgent: ANDROID });
    expect(realBrowser.permission()).toBeNull();
  });

  it('closes the notices that are shown', async () => {
    const [one, two] = [{ close: vi.fn() }, { close: vi.fn() }];
    browser(ANDROID, 'tab', undefined, [one, two]);
    await realBrowser.clear();
    expect(one.close).toHaveBeenCalledOnce();
    expect(two.close).toHaveBeenCalledOnce();
  });
});
