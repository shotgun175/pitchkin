import { expect, isLocalUrl, test } from '../fixtures';

type Profile = {
  width: number;
  height: number;
  dpr: number;
  touch: boolean;
  engine: 'chromium' | 'firefox' | 'webkit';
  standalone: boolean;
};

/** What each Playwright project must look like from inside the page (spec 12.6). */
const PROFILES: Record<string, Profile> = {
  'iphone-webkit': {
    width: 390,
    height: 664,
    dpr: 3,
    touch: true,
    engine: 'webkit',
    standalone: false,
  },
  'iphone-standalone': {
    width: 390,
    height: 797,
    dpr: 3,
    touch: true,
    engine: 'webkit',
    standalone: true,
  },
  'iphone-chromium': {
    width: 390,
    height: 664,
    dpr: 3,
    touch: true,
    engine: 'chromium',
    standalone: false,
  },
  'android-chromium': {
    width: 412,
    height: 839,
    dpr: 2.625,
    touch: true,
    engine: 'chromium',
    standalone: false,
  },
  'reflow-320': {
    width: 320,
    height: 664,
    dpr: 1,
    touch: false,
    engine: 'chromium',
    standalone: false,
  },
  'desktop-keyboard': {
    width: 1280,
    height: 800,
    dpr: 1,
    touch: false,
    engine: 'chromium',
    standalone: false,
  },
  'firefox-policy': {
    width: 1280,
    height: 720,
    dpr: 1,
    touch: false,
    engine: 'firefox',
    standalone: false,
  },
};

const HARNESS_URL = 'http://localhost:4173/harness';
const PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Pitchkin</title></head>' +
  '<body><p>Harness</p></body></html>';

test.beforeEach(async ({ page }) => {
  await page.route(HARNESS_URL, (route) => route.fulfill({ contentType: 'text/html', body: PAGE }));
});

test('the project matches its device profile', async ({ page, browserName }, testInfo) => {
  const profile = PROFILES[testInfo.project.name];
  expect(profile, `no profile for ${testInfo.project.name}`).toBeDefined();
  if (profile === undefined) return;
  await page.goto(HARNESS_URL);
  const seen = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio,
    touch: 'ontouchstart' in window,
    displayStandalone: window.matchMedia('(display-mode: standalone)').matches,
    navigatorStandalone: (navigator as Navigator & { standalone?: boolean }).standalone === true,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    language: navigator.language,
  }));
  expect(browserName).toBe(profile.engine);
  expect({ width: seen.width, height: seen.height, dpr: seen.dpr }).toEqual({
    width: profile.width,
    height: profile.height,
    dpr: profile.dpr,
  });
  if (profile.touch) expect(seen.touch).toBe(true);
  expect(seen.displayStandalone).toBe(profile.standalone);
  expect(seen.navigatorStandalone).toBe(profile.standalone);
  expect(seen.timeZone).toBe('America/New_York');
  expect(seen.language).toBe('en-US');
});

test('a request that leaves this machine is blocked and recorded (spec 12.1)', async ({
  page,
  offsite,
}) => {
  await page.goto(HARNESS_URL);
  const outcome = await page.evaluate(async () => {
    try {
      await fetch('https://example.com/');
      return 'reached';
    } catch {
      return 'blocked';
    }
  });
  expect(outcome).toBe('blocked');
  // 192.0.2.1 is reserved for documentation (RFC 5737): nothing answers there.
  const socket = await page.evaluate(
    () =>
      new Promise<string>((done) => {
        const ws = new WebSocket('ws://192.0.2.1/');
        ws.onclose = () => done('closed');
        setTimeout(() => done('still open or connecting'), 2000);
      }),
  );
  expect(socket).toBe('closed');
  expect(offsite.urls).toEqual(['https://example.com/', 'ws://192.0.2.1/']);
  offsite.urls.length = 0;
});

test('only loopback addresses count as local', () => {
  expect(isLocalUrl('http://localhost:5173/g/abc')).toBe(true);
  expect(
    isLocalUrl('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp'),
  ).toBe(true);
  expect(isLocalUrl('http://[::1]:8787/api/health')).toBe(true);
  expect(isLocalUrl('data:text/plain,hello')).toBe(true);
  expect(isLocalUrl('https://example.com/')).toBe(false);
  expect(isLocalUrl('http://localhost.example.com/')).toBe(false);
  expect(isLocalUrl('https://app.pitchkin.workers.dev/api/health')).toBe(false);
  expect(isLocalUrl('not a url')).toBe(false);
});
