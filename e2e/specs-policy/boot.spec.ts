import { newEntityId } from '@pitchkin/engine';
import { expect, test } from '../fixtures';
import { randomText } from '../people';
import { hear, refusedIn } from '../policy';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';
import { hasWorker } from '../queue';

/** Each kind of address, and the heading that its finished screen has on a phone that nobody uses yet. */
const ADDRESSES = [
  { name: 'the start', path: '/', heading: 'Pitchkin' },
  // The app has no screen for a link yet. What each of these two says of a link that nobody made comes with it.
  {
    name: 'the link of a group',
    path: `/g/${newEntityId(clock, rng)}#${randomText(16)}`,
    heading: "There's nothing here",
  },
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

for (const { name, path, heading } of ADDRESSES)
  test(`the policy refuses nothing when the app starts at ${name}`, async ({ page, context }) => {
    const said = hear(context);
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    // The page asks for the worker last of all, through a policy for Trusted Types of its own.
    await hasWorker(page);

    expect(await refusedIn(page)).toEqual({});
    expect(said).toEqual([]);
    // The whole address, so without the secret of a link.
    expect(page.url()).toBe(new URL(path.replace(/#.*/, ''), page.url()).href);
    expect(await page.title()).toBe('Pitchkin');
  });
