import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, isLocalUrl, test, type Offsite } from '../fixtures';
import { refuseLeftovers, startOffsiteProxy, withOffsiteProxy } from '../offsite-proxy';
import { ROOT } from '../stack';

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

/** Asks for an address from a page or a worker, and says what came of it. It is sent there as text. */
function attempt(url: string): Promise<string> {
  if (!url.startsWith('ws'))
    return fetch(url).then(
      () => 'reached',
      () => 'refused',
    );
  return new Promise((done) => {
    const socket = new WebSocket(url);
    socket.onopen = () => done('reached');
    socket.onclose = () => done('refused');
    setTimeout(() => done('still connecting'), 5_000);
  });
}

/** Asks for addresses from a web worker, one after the other. */
function attemptInWorker(o: { source: string; urls: string[] }): Promise<string[]> {
  const script = `onmessage = async ({ data }) => {
    const seen = [];
    for (const url of data) seen.push(await (${o.source})(url));
    postMessage(seen);
  }`;
  const worker = new Worker(URL.createObjectURL(new Blob([script])));
  return new Promise((done, fail) => {
    worker.onmessage = ({ data }) => done(data as string[]);
    worker.onerror = ({ message }) => fail(new Error(message));
    worker.postMessage(o.urls);
  });
}

/** Holds what was recorded against what a test expects, and empties it, because the test asked for it. */
function takeOffsite(offsite: Offsite, expected: Offsite): void {
  expect(offsite).toEqual(expected);
  offsite.urls.length = 0;
  offsite.hosts.length = 0;
}

// 192.0.2.1 is reserved for documentation (RFC 5737): nothing answers there.
const AWAY = [
  'https://example.com/a?b=c',
  'http://example.com/',
  'ws://192.0.2.1/',
  'wss://192.0.2.1/',
];
const AWAY_HOSTS = ['example.com:443', 'example.com:80', '192.0.2.1:80', '192.0.2.1:443'];
const REFUSED = AWAY.map(() => 'refused');
/** The guard on a page sees what its web workers fetch, but not their WebSockets. */
const OF_A_WORKER = { urls: AWAY.slice(0, 2), hosts: AWAY_HOSTS.slice(2) };

test('what a page asks for is refused and recorded with its address (spec 12.1)', async ({
  page,
  offsite,
}) => {
  await page.goto(HARNESS_URL);
  for (const url of AWAY) expect(await page.evaluate(attempt, url), url).toBe('refused');
  takeOffsite(offsite, { urls: AWAY, hosts: [] });
});

test('what a web worker asks for is refused and recorded', async ({ page, offsite }) => {
  await page.goto(HARNESS_URL);
  expect(await page.evaluate(attemptInWorker, { source: String(attempt), urls: AWAY })).toEqual(
    REFUSED,
  );
  takeOffsite(offsite, OF_A_WORKER);
});

test('what the phone of a person asks for goes through the same proxy', async ({
  account,
  offsite,
}) => {
  const robin = await account('Robin');
  await robin.page.route(HARNESS_URL, (route) =>
    route.fulfill({ contentType: 'text/html', body: PAGE }),
  );
  await robin.page.goto(HARNESS_URL);
  expect(
    await robin.page.evaluate(attemptInWorker, { source: String(attempt), urls: AWAY }),
  ).toEqual(REFUSED);
  takeOffsite(offsite, OF_A_WORKER);
});

test.describe('with a server on this machine', () => {
  let origin = '';
  const server = createServer((request, response) => {
    if (request.url === '/away') response.writeHead(302, { location: 'https://example.com/' });
    if (request.url === '/sw.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' });
      response.end(`onmessage = (event) => event.waitUntil(
        (${String(attempt)})(event.data).then((seen) => event.source.postMessage(seen)))`);
      return;
    }
    response.end('local');
  });

  test.beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  test.afterAll(async () => {
    await new Promise((done) => server.close(done));
  });

  test('a page that stays on this machine records nothing', async ({ page, offsite }) => {
    await page.goto(`${origin}/`);
    await expect(page.locator('body')).toHaveText('local');
    expect(await page.evaluate(attempt, `${origin}/again`)).toBe('reached');
    expect(offsite).toEqual({ urls: [], hosts: [] });
  });

  test('the request fixture reaches this machine only', async ({ request, offsite }) => {
    expect(await (await request.get(`${origin}/`)).text()).toBe('local');
    const answer = await request.post('http://example.com/a?b=c', { data: 'body' });
    expect(answer.status()).toBe(403);
    await request.get('https://example.com/a?b=c').catch(() => undefined);
    await request.get(`${origin}/away`).catch(() => undefined);
    takeOffsite(offsite, {
      urls: [],
      hosts: ['example.com:80', 'example.com:443', 'example.com:443'],
    });
  });

  test('a context of its own reaches this machine only', async ({ browser, offsite }) => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(`${origin}/`);
      await expect(page.locator('body')).toHaveText('local');
      for (const url of AWAY) expect(await page.evaluate(attempt, url), url).toBe('refused');
      expect(await page.evaluate(attemptInWorker, { source: String(attempt), urls: AWAY })).toEqual(
        REFUSED,
      );
    } finally {
      await context.close();
    }
    takeOffsite(offsite, { urls: [], hosts: [...AWAY_HOSTS, ...AWAY_HOSTS] });
  });

  test('a redirect that leaves this machine is refused and recorded', async ({ page, offsite }) => {
    await expect(page.goto(`${origin}/away`, { timeout: 10_000 })).rejects.toThrow();
    takeOffsite(offsite, { urls: ['https://example.com/'], hosts: ['example.com:443'] });
  });

  test('what a service worker asks for is refused and recorded', async ({
    page,
    browserName,
    offsite,
  }) => {
    await page.goto(`${origin}/`);
    const seen = await page.evaluate(async (url) => {
      await navigator.serviceWorker.register('/sw.js');
      const { active } = await navigator.serviceWorker.ready;
      return new Promise((done) => {
        navigator.serviceWorker.onmessage = ({ data }) => done(data);
        active?.postMessage(url);
      });
    }, 'https://example.com/a?b=c');
    expect(seen).toBe('refused');
    // Only Chromium shows the guard what a service worker asks for; the proxy has it in the others.
    takeOffsite(
      offsite,
      browserName === 'chromium'
        ? { urls: ['https://example.com/a?b=c'], hosts: [] }
        : { urls: [], hosts: ['example.com:443'] },
    );
  });

  test('a way out is refused where Chromium goes around a proxy by itself', async ({
    browser,
    browserName,
    playwright,
    offsite,
  }) => {
    // One is on this machine, but not on the bypass list; to the other Chromium would send over the network.
    const urls = ['http://127.0.0.2:81/', 'http://169.254.13.37:81/'];
    const launched = await playwright[browserName].launch();
    try {
      for (const each of [browser, launched]) {
        const context = await each.newContext();
        const page = await context.newPage();
        await page.goto(`${origin}/`);
        for (const url of urls) expect(await page.evaluate(attempt, url), url).toBe('refused');
        await context.close();
      }
    } finally {
      await launched.close();
    }
    const hosts = ['127.0.0.2:81', '169.254.13.37:81'];
    takeOffsite(offsite, { urls: [], hosts: [...hosts, ...hosts] });
  });
});

/** What a run of Playwright says as JSON, as far as it is read here. */
type Said = { message: string }[];
type Result = { errors: Said; attachments: { name: string; body?: string }[] };
type Specs = {
  specs: { title: string; tests: { results: Result[] }[] }[];
  suites?: Specs[];
};

test('a test that asks for another machine fails with the right words', async ({
  browserName,
}, testInfo) => {
  const project = {
    webkit: 'iphone-webkit',
    chromium: 'iphone-chromium',
    firefox: 'firefox-policy',
  };
  test.skip(testInfo.project.name !== project[browserName], 'one project of each engine is enough');
  test.setTimeout(90_000);
  const args = [
    ...[createRequire(import.meta.url).resolve('@playwright/test/cli'), 'test'],
    ...['-c', join(ROOT, 'e2e', 'failing.config.ts'), `--project=${testInfo.project.name}`],
    ...['--reporter=json', `--output=${testInfo.outputPath('failing')}`],
  ];
  const { code, stdout } = await new Promise<{ code: unknown; stdout: string }>((done) => {
    const env = { ...process.env, FORCE_COLOR: '0' };
    execFile(
      process.execPath,
      args,
      { cwd: ROOT, env, maxBuffer: 2 ** 26, timeout: 80_000 },
      (error, out) => done({ code: error?.code ?? 0, stdout: out }),
    );
  });
  expect(code, stdout).toBe(1);
  const report = JSON.parse(stdout) as Specs & { errors: Said };
  const results = new Map<string, Result>();
  const collect = ({ specs, suites = [] }: Specs): void => {
    for (const { title, tests } of specs)
      for (const { results: tries } of tests)
        for (const result of tries) results.set(title, result);
    suites.forEach(collect);
  };
  collect({ specs: [], suites: report.suites ?? [] });

  expect(report.errors.map(({ message }) => message)).toEqual([
    expect.stringContaining('asked for by the last test of this worker: example.com:82'),
  ]);
  expect(results.get('it passes')?.errors).toEqual([]);
  const left = 'Error: requests that tried to leave this machine';
  for (const [title, ...parts] of [
    ['its page asks for another machine', left, '"https://example.com/a"'],
    ['something other than a page asks for another machine', left, '"example.com:80"'],
    ['it empties the lists', 'asked for before this test began: example.com:81'],
    ['it fails by itself', 'Error: on purpose'],
  ] as const) {
    const errors = results.get(title)?.errors.map(({ message }) => message) ?? [];
    expect(errors, title).toHaveLength(1);
    for (const part of parts) expect(errors[0], title).toContain(part);
  }
  // The page closes before the check, but what looks at it after a test that failed still finds it.
  const kept = results.get('it fails by itself')?.attachments ?? [];
  expect(kept.map(({ name }) => name)).toEqual(
    expect.arrayContaining(['trace', 'screenshot', 'error-context']),
  );
  for (const name of ['seen by a hook', 'seen by a fixture']) {
    const body = kept.find((each) => each.name === name)?.body ?? '';
    expect(Buffer.from(body, 'base64').toString(), name).toBe('still open');
  }
});

const afterwards = test.extend<{ seen: { offsite?: Offsite } }>({
  // eslint-disable-next-line no-empty-pattern
  seen: async ({}, use) => use({}),
  context: async ({ context, seen }, use) => {
    await use(context);
    // The check is over by now.
    expect(context.pages()).toEqual([]);
    expect(seen.offsite?.urls).toBe(seen.offsite?.hosts);
  },
});
afterwards('no page is left to ask once a test is checked', async ({ page, offsite, seen }) => {
  seen.offsite = offsite;
  expect(page.context().pages()).toEqual([page]);
});

test('a host that arrived too late is named, with when it was asked for', async () => {
  expect(() => refuseLeftovers([], 'before this test began')).not.toThrow();
  const hosts = ['example.com:443', '192.0.2.1:80'];
  expect(() => refuseLeftovers(hosts, 'before this test began')).toThrow(
    /^asked for before this test began: example\.com:443, 192\.0\.2\.1:80$/,
  );
  // The test after the next one must not hear of them again.
  expect(hosts).toEqual([]);

  const worker = withOffsiteProxy((proxy) => {
    proxy.hosts.push('example.com:443');
    return Promise.resolve();
  });
  await expect(worker).rejects.toThrow(
    'asked for by the last test of this worker: example.com:443',
  );
  await withOffsiteProxy(() => Promise.resolve());
});

test('the proxy refuses whatever it is sent, and records the host and the port only', async () => {
  const proxy = await startOffsiteProxy();
  const port = Number(new URL(proxy.url).port);
  const send = async (text: string): Promise<string> => {
    const socket = connect(port, '127.0.0.1');
    socket.end(text);
    let answer = '';
    for await (const chunk of socket.setEncoding('utf8')) answer += String(chunk);
    return answer;
  };
  const upgrade = 'Connection: Upgrade\r\nUpgrade: websocket\r\n';
  try {
    for (const [text, host] of [
      ['CONNECT example.com:443 HTTP/1.1\r\nHost: other.example\r\n\r\n', 'example.com:443'],
      ['CONNECT [2001:db8::1]:8443 HTTP/1.1\r\n\r\n', '[2001:db8::1]:8443'],
      ['GET http://example.com/a?b=c HTTP/1.1\r\nHost: other.example\r\n\r\n', 'example.com:80'],
      ['GET http://u:p@example.com:81/ HTTP/1.1\r\n\r\n', 'example.com:81'],
      [`GET /a?b=c HTTP/1.1\r\nHost: example.com\r\n${upgrade}\r\n`, 'example.com:80'],
      [`GET ws://example.com/a HTTP/1.1\r\n${upgrade}\r\n`, 'example.com:80'],
      ['POST /a HTTP/1.1\r\nHost: example.com:82\r\nExpect: x\r\n\r\n', 'example.com:82'],
      ['GET /a?b=c HTTP/1.1\r\n\r\n', 'unreadable'],
      ['\u0016\u0003\u0001 not http\r\n\r\n', 'unreadable'],
      [`GET http://example.com/${'a'.repeat(60_000)} HTTP/1.1\r\n\r\n`, 'example.com:80'],
    ] as const) {
      const answer = await send(text);
      expect(answer, text).toMatch(/^HTTP\/1\.1 403 Forbidden\r\n/);
      expect(answer, text).toMatch(/\r\nConnection: close\r\n/i);
      expect(proxy.hosts.splice(0), text).toEqual([host]);
    }
    // It may hang up while the rest of this is still on its way, so what comes back is not certain.
    await send(`GET / HTTP/1.1\r\nX: ${'a'.repeat(100_000)}\r\n\r\n`).catch(() => undefined);
    expect(proxy.hosts.splice(0)).toEqual(['too long to read']);
  } finally {
    // One that says nothing and stays must not keep it from ending.
    const silent = connect(port, '127.0.0.1').on('error', () => undefined);
    await once(silent, 'connect');
    await proxy.stop();
  }
  await expect(send('GET / HTTP/1.1\r\n\r\n')).rejects.toThrow('ECONNREFUSED');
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
