import { newEntityId } from '@pitchkin/engine';
import type { Page, Response } from '@playwright/test';
import { listen, refusedIn } from '../console';
import { expect, test } from '../fixtures';
import { ORIGIN, randomText } from '../people';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';
import { hasWorker } from '../queue';

type Address = {
  name: string;
  path: string;
  /** What its finished screen says on a phone that nobody uses yet. */
  heading: string;
  /** What it says when it starts again, without the secret that is in no address any more. */
  later?: string;
};
/** Each kind of address. */
const ADDRESSES: readonly Address[] = [
  { name: 'the start', path: '/', heading: 'Pitchkin' },
  {
    name: 'the link of a group',
    path: `/g/${newEntityId(clock, rng)}#${randomText(16)}`,
    heading: "This link doesn't work anymore",
    later: 'Not on this phone',
  },
  // The app does nothing with an invite yet. What it says of one that nobody made comes with that screen.
  {
    name: 'an invite',
    path: `/i/${randomText(16)}#${randomText(32)}`,
    heading: "There's nothing here",
  },
  { name: 'a path that leads nowhere', path: '/no/such/path', heading: "There's nothing here" },
  { name: 'the page about privacy', path: '/privacy', heading: 'Your privacy' },
  {
    name: 'the page about harassment',
    path: '/help/safety',
    heading: 'If someone in a group is harassing you',
  },
];

/**
 * Loads the page and waits for the screen, and for the answer that nobody is signed in: two of the pages show
 * before the app has asked. Firefox says nothing in its console of an answer that refuses, so it is held here.
 */
async function start(
  page: Page,
  load: () => Promise<Response | null>,
  heading: string,
): Promise<Response | null> {
  const [asked, answer] = await Promise.all([
    // With the link of a group the app also asks what group that is.
    page.waitForResponse(`${ORIGIN}/api/sync`),
    load(),
  ]);
  expect.soft(asked.status()).toBe(401);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  return answer;
}

for (const { name, path, heading, later = heading } of ADDRESSES)
  test(`the policy refuses nothing when the app starts at ${name}`, async ({ page, context }) => {
    const faults: string[] = [];
    listen(context, faults, false, true);
    await start(page, () => page.goto(path), heading);
    // The page asks for the worker last of all, through a policy for Trusted Types of its own.
    await hasWorker(page);

    expect(await refusedIn(page)).toEqual({});
    expect(faults).toEqual([]);
    // The whole address, so without the secret of a link.
    expect(page.url()).toBe(new URL(path.replace(/#.*/, ''), page.url()).href);
    expect(await page.title()).toBe('Pitchkin');

    // Every later start gets the page from the worker, with the headers that it kept.
    const kept = await start(page, () => page.reload(), later);
    expect(kept?.fromServiceWorker()).toBe(true);
    expect(kept?.headers()).toMatchObject({
      'content-security-policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
      'x-frame-options': 'DENY',
    });
    expect(await refusedIn(page)).toEqual({});
    expect(faults).toEqual([]);
  });
