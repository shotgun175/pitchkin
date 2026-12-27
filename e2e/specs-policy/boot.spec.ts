import { newEntityId } from '@pitchkin/engine';
import type { Page, Response } from '@playwright/test';
import { listen, refusalsOf, refusedIn } from '../console';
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
  /** Where the app asks what its link is for, which the server does not know. */
  asks?: string;
};
/** What every start is told by the server: nobody is signed in. */
const NOBODY = '401 /api/sync';
/** Each kind of address. */
const ADDRESSES: readonly Address[] = [
  { name: 'the start', path: '/', heading: 'Pitchkin' },
  {
    name: 'the link of a group',
    path: `/g/${newEntityId(clock, rng)}#${randomText(16)}`,
    heading: "This link doesn't work anymore",
    later: 'Not on this phone',
    asks: '/api/join/peek',
  },
  {
    name: 'an invite',
    path: `/i/${randomText(16)}#${randomText(32)}`,
    heading: "This invite link isn't valid",
    later: 'Open the invite link again',
    asks: '/api/invites/check',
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
 * Loads the page and waits for the screen, and for the first answer to a sync: two of the pages show before the
 * app has asked. The screen has its time from the load, so that one which comes late is a fault. The WebKit of
 * these tests now and then holds a page for three seconds and more at the first look into its storage.
 */
async function start(
  page: Page,
  load: () => Promise<Response | null>,
  heading: string,
): Promise<Response | null> {
  const [answer] = await Promise.all([
    load().then(async (loaded) => {
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading, {
        timeout: page.context().browser()?.browserType().name() === 'webkit' ? 8_000 : 5_000,
      });
      return loaded;
    }),
    page.waitForResponse(`${ORIGIN}/api/sync`),
  ]);
  return answer;
}

for (const { name, path, heading, later = heading, asks } of ADDRESSES)
  test(`the policy refuses nothing when the app starts at ${name}`, async ({ page, context }) => {
    const faults: string[] = [];
    listen(context, faults, false, true);
    // By address, because Firefox writes nothing in its console of an answer that refuses.
    const refusals = refusalsOf(context);
    await start(page, () => page.goto(path), heading);
    // The page asks for the worker last of all, through a policy for Trusted Types of its own.
    await hasWorker(page);

    expect(await refusedIn(page)).toEqual({});
    expect(faults).toEqual([]);
    expect([...refusals].sort()).toEqual([NOBODY, ...(asks === undefined ? [] : [`404 ${asks}`])]);
    // The whole address, so without the secret of a link.
    expect(page.url()).toBe(new URL(path.replace(/#.*/, ''), page.url()).href);
    expect(await page.title()).toBe('Pitchkin');

    // Every later start gets the page from the worker, with the headers that it kept.
    refusals.clear();
    const kept = await start(page, () => page.reload(), later);
    expect(kept?.fromServiceWorker()).toBe(true);
    expect(kept?.headers()).toMatchObject({
      'content-security-policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
      'x-frame-options': 'DENY',
    });
    expect(await refusedIn(page)).toEqual({});
    expect(faults).toEqual([]);
    // Without its secret a link is no question for the server any more.
    expect([...refusals]).toEqual([NOBODY]);
  });
