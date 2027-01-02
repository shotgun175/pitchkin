import type { Page } from '@playwright/test';
import { hearRefusals, listen, refusedIn } from '../console';
import { expect, test } from '../fixtures';

// What boot.spec.ts finds nothing of, put into the page on purpose: were it not found here, that test would
// prove nothing.

type Answer = { body: string; headers: Record<string, string> };

/** Opens the app with its page or the headers of it changed on the way from the server. */
async function openChanged(page: Page, change: (answer: Answer) => Answer): Promise<void> {
  await page.route('/', async (route) => {
    const response = await route.fetch();
    const answer = change({ body: await response.text(), headers: response.headers() });
    await route.fulfill({ response, ...answer });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pitchkin');
}

/** Puts a text before another one that is there once. */
function before(body: string, mark: string, text: string): string {
  const parts = body.split(mark);
  expect(parts, `one ${mark} in the page`).toHaveLength(2);
  return parts.join(`${text}${mark}`);
}

test('the policy stops what it must stop, and each is counted once', async ({
  page,
  context,
  offsite,
}) => {
  const said: string[] = [];
  listen(context, said, false, true);
  await openChanged(page, ({ body, headers }) => ({
    body: before(
      body,
      '</body>',
      '<script>window.__ran=1</script><p id="styled" style="color:red">Styled</p>',
    ),
    headers,
  }));
  const seen = await page.evaluate(async () => {
    let isTypeError = false;
    const part = document.createElement('div');
    try {
      part.innerHTML = '<b>bold</b>';
    } catch (error) {
      isTypeError = error instanceof TypeError;
    }
    const isSent = await fetch('https://example.com/').then(
      () => true,
      () => false,
    );
    const styled = document.querySelector('#styled');
    return {
      isTypeError,
      isSent,
      made: part.childNodes.length,
      ran: '__ran' in window,
      color: styled && getComputedStyle(styled).color,
      plain: getComputedStyle(document.body).color,
    };
  });
  // The script did not run and the style did not show, whatever was counted.
  expect(seen).toEqual({
    ...{ isTypeError: true, isSent: false, made: 0, ran: false },
    ...{ color: seen.plain, plain: seen.plain },
  });
  await expect
    .poll(() => refusedIn(page))
    .toEqual({
      ...{ 'script-src-elem': 1, 'style-src-attr': 1 },
      ...{ 'require-trusted-types-for': 1, 'connect-src': 1 },
    });
  // The console names the three as well, but not innerHTML, where static/tt.js throws before the browser speaks.
  const named = (): string[] =>
    ['script-src', 'style-src', 'connect-src'].filter((directive) =>
      said.some((text) => text.includes(directive)),
    );
  await expect.poll(named).toEqual(['script-src', 'style-src', 'connect-src']);
  // The policy came first: the proxy never heard of the request, and neither did the guard on the page.
  expect(offsite).toEqual({ urls: [], hosts: [] });
});

test('a string that was refused is heard, though the app says nothing and the page is gone', async ({
  page,
  context,
}) => {
  const said: string[] = [];
  listen(context, said, false, true);
  await hearRefusals(context);
  await openChanged(page, (answer) => answer);
  // Firefox calls it an error when a page goes away while its font is still on the way.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(() => {
    for (const text of ['<b>one</b>', '<b>two</b>'])
      try {
        document.createElement('div').innerHTML = text;
      } catch {
        // As an app that goes on without it.
      }
    location.href = '/robots.txt';
  });
  await page.waitForURL('/robots.txt');
  await expect.poll(() => said).toEqual(['the content policy refused require-trusted-types-for']);
});

test('a directive that the browser does not know is heard', async ({ page, context }) => {
  const said: string[] = [];
  listen(context, said, false, true);
  await openChanged(page, ({ body, headers }) => ({
    body: before(body, "default-src 'none'", "no-such-directive 'none'; "),
    headers,
  }));
  await expect.poll(() => said).toEqual([expect.stringContaining('no-such-directive')]);
});

test('a feature that the browser does not know is heard', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'WebKit and Firefox say nothing of such a feature');
  const said: string[] = [];
  listen(context, said, false, true);
  await openChanged(page, ({ body, headers }) => ({
    body,
    headers: {
      ...headers,
      'permissions-policy': `${headers['permissions-policy']}, no-such-feature=()`,
    },
  }));
  await expect
    .poll(() => said)
    .toEqual([expect.stringContaining("Unrecognized feature: 'no-such-feature'")]);
});
