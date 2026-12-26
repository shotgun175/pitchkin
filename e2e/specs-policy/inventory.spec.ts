import type { SignupReply, SyncReply } from '@pitchkin/engine';
import type { Page } from '@playwright/test';
import { refusedIn } from '../console';
import { expect, test } from '../fixtures';
import { hasSigninKey, isWholeWalk } from '../policy-walk';
import { clock } from '../ports/clock';
import { queueComments } from '../queue';
import { SCREENS, type Screen } from '../screens';
import { EMULATOR } from '../stack';
import { openScreen } from '../sweep';
import { heading } from '../texts';
import type { World } from '../world';

// Every screen of the app as it is deployed, in every engine. This takes long, so it is for the night.

test.setTimeout(60_000);

/** The screens that are behind an email of the sign-in service. */
const NEEDS_KEY = ['signin-reset-sent', 'invite-verify'];
const SIGNIN_SERVICE = /^https:\/\/((?:identitytoolkit|securetoken)\.googleapis\.com\/.*)$/;

/** What the server says to a new account. The app keeps who that is, and its next sync has to say the same. */
const ACCOUNT = { id: '0199f2a0-0000-7000-8000-000000000001', name: 'Sam' };
const SIGNED_UP: SignupReply = {
  ...{ account: ACCOUNT, fresh: true, me: { account: ACCOUNT.id, tag: 'made' } },
  codes: Array.from({ length: 10 }, (_, n) => `ABCD-EFGH-JKMN-PQR${n}`),
};
const profile = { ...ACCOUNT, email: null, role: 'member', currency: 'USD', locale: 'en' } as const;
const SYNCED: SyncReply = {
  ...{
    now: clock.now(),
    me: SIGNED_UP.me,
    groups: [],
    gone: [],
    results: [],
    ops: [],
    more: false,
  },
  account: {
    ...{ seq: 0, rev: 1, events: [], more: false },
    set: {
      profile: { ...profile, time_zone: null },
      ...{ contacts: [], contact_seats: [], blocks: [], invites: [] },
    },
  },
  config: {
    vapid: { key: '', fp: '' },
    push: { fp: '', subscribed: false, ep: null },
    ...{ min_version: '0.0.0', notices: [] },
  },
};

/** Opens the recovery codes by a passkey, which only Chromium could play: here the page and the server make it up. */
async function openCodes(w: World): Promise<Page> {
  const page = await w.visitor();
  await page.addInitScript(() => {
    const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer;
    const passkey = {
      ...{ id: 'cGFzc2tleQ', rawId: bytes('passkey'), type: 'public-key' },
      authenticatorAttachment: 'platform',
      response: {
        ...{ clientDataJSON: bytes('client'), attestationObject: bytes('made') },
        getTransports: () => ['internal'],
      },
      getClientExtensionResults: () => ({}),
    };
    Object.defineProperty(window, 'PublicKeyCredential', { value: () => undefined });
    Object.defineProperty(navigator, 'credentials', {
      value: { create: () => Promise.resolve(passkey) },
    });
  });
  await page.route('**/api/auth/passkey/options', (route) =>
    route.fulfill({
      json: {
        options: {
          ...{ challenge: 'Y2hhbGxlbmdl', rp: { id: 'localhost', name: 'Pitchkin' } },
          user: { id: 'dXNlcg', name: ACCOUNT.name, displayName: ACCOUNT.name },
          pubKeyCredParams: [],
        },
      },
    }),
  );
  await page.route('**/api/auth/passkey/verify', async (route) => {
    // From now on the real server, which knows no such account, would end the session.
    await page.route('**/api/sync', (sync) => sync.fulfill({ json: SYNCED }));
    await route.fulfill({ json: SIGNED_UP });
  });
  await page.goto((await w.people.invite()).path);
  await heading(page, 'invite.title');
  await page.locator('main form input').fill(ACCOUNT.name);
  await page.locator('main form button[type="submit"]').click();
  await heading(page, 'codes.title');
  await expect(page.locator('main ol li')).toHaveCount(10);
  return page;
}

/** Has no sync of a page get through. Playwright's own way does not work once a service worker has the page. */
function loseSyncs(): void {
  const { fetch: send } = window;
  window.fetch = (url, init) =>
    url === '/api/sync' ? Promise.reject(new TypeError('no network')) : send(url, init);
}

/** Asks about signing out with changes that wait. Without a network Firefox would open no page a second time. */
async function openSignout(w: World): Promise<Page> {
  const { page, context } = await w.people.account(ACCOUNT.name);
  const { id } = await w.people.group({ context }, { name: 'Book club', seats: ['Kim'] });
  await page.goto('/');
  await expect(page.locator('main li small')).toBeVisible();
  await page.evaluate(loseSyncs);
  await page.addInitScript(loseSyncs);
  await queueComments(page, id, 3);
  await page.goto('/you');
  await expect(page.getByRole('radio').first()).toBeVisible();
  await page.locator('main > button').last().click();
  await expect(page.locator('dialog[open] strong')).toBeVisible();
  return page;
}

/** The screens that cannot be opened here in the way of screens.ts. */
const OPEN: Partial<Record<string, Screen['open']>> = {
  codes: openCodes,
  'you-signout-ask': openSignout,
  // The diagnostics below it are not in a build for people.
  about: async (w) => {
    const page = await w.robin();
    await page.goto('/you/about');
    await heading(page, 'about.title');
    return page;
  },
};

/** The same world, where the sign-in service of the internet is the emulator. */
const withEmulator = (w: World): World => ({
  ...w,
  visitor: async () => {
    const page = await w.visitor();
    await page.context().route(SIGNIN_SERVICE, async (route) => {
      // A request cannot be sent on from https: to http:, so it is asked anew.
      const url = route.request().url().replace(SIGNIN_SERVICE, `${EMULATOR}/$1`);
      await route.fulfill({ response: await route.fetch({ url }) });
    });
    return page;
  },
});

if (isWholeWalk()) {
  test('the screens that are named here are there', () => {
    const ids = SCREENS.map(({ id }) => id);
    expect(ids).toEqual(expect.arrayContaining([...NEEDS_KEY, ...Object.keys(OPEN)]));
  });

  for (const screen of SCREENS)
    test(`nothing is refused on the screen ${screen.id}`, async ({ worldIn, offsite }) => {
      const needsKey = NEEDS_KEY.includes(screen.id);
      // No other screen may be left out.
      test.skip(needsKey && !hasSigninKey(), 'this build has no key, so its emails are off');
      const open = OPEN[screen.id] ?? screen.open;
      const { page, faults } = await openScreen(
        { ...screen, open: (w) => open(needsKey ? withEmulator(w) : w) },
        worldIn,
        'en-US',
      );
      expect(await refusedIn(page)).toEqual({});
      expect(faults).toEqual([]);
      if (needsKey)
        expect(offsite.urls.splice(0).filter((url) => !SIGNIN_SERVICE.test(url))).toEqual([]);
    });
}
