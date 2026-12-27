import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { App } from '../../../src/lib/app/app.svelte';
import { diagnosticLines, type DiagnosticApp } from '../../../src/lib/app/diagnostics';
import { i18n } from '../../../src/lib/i18n/index.svelte';
import type { SettingsStore } from '../../../src/lib/db/settings';
import About from '../../../src/lib/ui/About.svelte';
import Friends from '../../../src/lib/ui/Friends.svelte';
import Privacy from '../../../src/lib/ui/Privacy.svelte';
import Safety from '../../../src/lib/ui/Safety.svelte';
import { ShownApp } from '../fixtures/shown-app.svelte';
import { expectNoAxe } from '../ui/axe';
import { expectNoOverflow, find } from '../ui/look';

beforeEach(() => i18n.use('en'));
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  Reflect.deleteProperty(window, '__pkCsp');
});

/** What must be in no line: an address of a subscription, an account, a tag. */
const SECRETS = [
  'https://push.example.com/abc',
  '0b1f9c3e-0000-4000-8000-00000000abcd',
  'tag-of-me',
];
const app: DiagnosticApp & Pick<App, 'phase'> = {
  phase: 'ready',
  identity: { tag: 'tag-of-me', account: '0b1f9c3e-0000-4000-8000-00000000abcd' },
  answered: true,
  last: { status: 'done', discarded: 0, newOps: 0, gone: [] },
  pushState: () =>
    Promise.resolve({
      ...{ permission: 'granted', fp: '99regRLb9qnXoIv3' },
      server: { fp: '99regRLb9qnXoIv3', subscribed: true, ep: 'https://push.example.com/abc' },
    } as Awaited<ReturnType<App['pushState']>>),
};

describe('About', () => {
  it('says which version it is, and leads to the source and the licenses', async () => {
    const { container } = await render(About, { app, version: '1.2.3', build: 'abc1234' });
    expect(find(container, '.app').innerText).toContain('Version 1.2.3 (abc1234)');
    const links = [...container.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://github.com/shotgun175/pitchkin',
      '/licenses.txt',
    ]);
    await expect.poll(() => container.querySelector('.pk-diagnostics li')).not.toBeNull();
    expectNoOverflow(container);
    await expectNoAxe(container);
  });

  it('reads the lines anew once the server has answered', async () => {
    const early = new ShownApp({} as SettingsStore);
    early.answered = false;
    const { container } = await render(About, {
      app: Object.assign(early, { pushState: app.pushState }).asApp,
    });
    const lines = find(container, 'main');
    await expect.poll(() => lines.innerText).toContain('session answered: no');
    early.answered = true;
    await expect.poll(() => lines.innerText).toContain('session answered: yes');
  });

  it('copies the lines that it shows, and nothing else', async () => {
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const { container } = await render(About, { app });
    await expect.poll(() => container.querySelectorAll('.pk-diagnostics li').length).not.toBe(0);
    const shown = [...container.querySelectorAll('.pk-diagnostics li')].map(
      ({ textContent }) => textContent,
    );
    await page.getByRole('button', { name: 'Copy these lines' }).click();
    await expect.poll(() => container.innerText).toContain('Copied.');
    expect(write.mock.calls).toEqual([[shown.join('\n')]]);
    write.mockRejectedValue(new Error('no'));
    await page.getByRole('button', { name: 'Copy these lines' }).click();
    await expect.poll(() => container.innerText).toContain("This browser didn't let the app copy.");
  });
});

describe('the lines of the diagnostics', () => {
  it('say what the app and the browser know', async () => {
    window.__pkCsp = { 'img-src': 2 };
    localStorage.setItem('gave_up', '1');
    const lines = await diagnosticLines(app);
    for (const line of [
      'csp img-src: 2',
      'notices: granted',
      'notices key: 99regRLb9qnXoIv3',
      'server key: 99regRLb9qnXoIv3',
      'server has it: yes',
      'session: account',
      'session answered: yes',
      'last sync: done',
      'storage:gave_up',
    ])
      expect(lines).toContain(line);
    expect(lines.some((line) => /^version: \d/.test(line))).toBe(true);
    expect(lines.some((line) => /^kept: (yes|no|unknown)$/.test(line))).toBe(true);
  });

  it('hold no address, no account and no tag', async () => {
    const all = (await diagnosticLines(app)).join('\n');
    for (const secret of [...SECRETS, location.host, 'http']) expect(all).not.toContain(secret);
  });

  it('hide what somebody else stored under a name of their own', async () => {
    for (const key of [
      'ana@example.com',
      'Ana Bauer',
      '\u{1F600}',
      'q83vASNFZ4mrze8BI0VniavN7wEjRWeJ',
      'https://pitchkin.example/g/1#abc',
      'b3c1f0aa-1111-4222-8333-444455556666',
    ])
      localStorage.setItem(key, 'x');
    const all = (await diagnosticLines(app)).join('\n');
    for (const part of ['ana@', 'Bauer', '\u{1F600}', 'q83vASNF', 'pitchkin.example', 'b3c1f0aa'])
      expect(all).not.toContain(part);
    expect(all).toContain('storage: hidden');
  });

  it('hide such a name wherever it is stored', async () => {
    const names = ['shell-Ana Bauer', 'updated_at of Ana Bauer', 'receipts/ana@example.com'];
    vi.spyOn(caches, 'keys').mockResolvedValue([...names, 'shell-abc1234']);
    for (const name of names) sessionStorage.setItem(name, 'x');
    sessionStorage.setItem('updated_at', '1');
    const lines = await diagnosticLines(app);
    for (const line of [
      'cache: hidden',
      'cache:shell-abc1234',
      'session: hidden',
      'session:updated_at',
    ])
      expect(lines).toContain(line);
    for (const part of ['Bauer', 'ana@']) expect(lines.join('\n')).not.toContain(part);
  });

  it('show the version of the worker only when it is one', async () => {
    vi.spyOn(navigator.serviceWorker, 'controller', 'get').mockReturnValue({} as ServiceWorker);
    const answer = vi.spyOn(window, 'fetch');
    for (const [version, line] of [
      ['abc1234', 'worker: abc1234'],
      ['<b>Ana Bauer</b>', 'worker: none'],
      ['https://pitchkin.example/g/1#abc', 'worker: none'],
    ] as const) {
      answer.mockResolvedValueOnce(Response.json({ version }));
      expect(await diagnosticLines(app)).toContain(line);
    }
  });

  it('come also when the browser answers nothing', async () => {
    vi.spyOn(navigator.storage, 'persisted').mockRejectedValue(new Error('no'));
    const pushState = (): Promise<never> => Promise.reject(new Error('no'));
    const lines = await diagnosticLines({ ...app, identity: null, last: null, pushState });
    for (const line of ['kept: unknown', 'notices: none', 'session: none', 'last sync: none'])
      expect(lines).toContain(line);
    expect(lines).toContain('session answered: no');
  });
});

describe('the pages with fixed texts', () => {
  const PAGES = [
    ['Friends', Friends, {}],
    ['Your privacy', Privacy, { app }],
    ['If someone in a group is harassing you', Safety, { app }],
  ] as const;
  it.each(PAGES)('%s has one title and can be read by everybody', async (title, Page, props) => {
    const { container } = await render(Page as typeof Privacy, props as { app: App });
    await expect.element(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    expectNoOverflow(container);
    await expectNoAxe(container);
  });

  it('say first what to do in danger', async () => {
    const { container } = await render(Safety, { app });
    expect(find(container, 'h2').innerText).toBe('Get help near you');
  });

  // The one sign-in that both may share is copied at most once, when Pitchkin is put on the Home Screen.
  it('do not promise that a sign-out in Safari ends the Pitchkin on the Home Screen too', async () => {
    for (const Page of [Privacy, Safety]) {
      const { container, unmount } = await render(Page, { app });
      expect(container.innerText).toContain(
        'Pitchkin in Safari and on the Home Screen can be signed in separately. Open the other one afterwards',
      );
      expect(container.innerText).not.toContain('signs out both');
      await unmount();
    }
  });

  it('say that a passkey stays on the phone', async () => {
    for (const Page of [Privacy, Safety]) {
      const { container, unmount } = await render(Page, { app });
      expect(container.innerText).toContain(
        "A passkey you made on this phone stays in the phone's",
      );
      // The sentence about both holds for everybody, the one about a phone of somebody else's for few.
      const [both, passkey] = ['Pitchkin in Safari and on the', 'A passkey you made'].map((words) =>
        container.innerText.indexOf(words),
      );
      expect(passkey).toBeGreaterThan(both ?? Infinity);
      await unmount();
    }
  });

  it('name who sees the internet address, who keeps a passkey, and what ends a sign-out', async () => {
    const { container } = await render(Privacy, { app });
    for (const words of [
      'Cloudflare sees your internet address whenever you use Pitchkin',
      "A passkey is kept by your phone's password keeper",
      "until you open Pitchkin on this phone again while you're online",
    ])
      expect(container.innerText).toContain(words);
  });

  it('do not say that groups are gone for good, since a sign-in or the link brings some back', async () => {
    const { container } = await render(Safety, { app });
    expect(container.innerText).toContain('you may not be able to look at them any more.');
  });

  it('say how a sign-up goes that nobody finished, and when it goes by itself', async () => {
    const { container } = await render(Privacy, { app });
    // The words of the two buttons, as they stand there.
    for (const words of ['Finish signing up', 'Cancel the sign-up', 'after 14 days'])
      expect(container.innerText).toContain(words);
    // The login at Google can be deleted only by the page that made it.
    expect(container.innerText).toContain("a sign-up you haven't finished from this phone");
    expect(container.innerText).toContain('Google may keep the email');
  });

  it('name the two marks that the app keeps in the browser', async () => {
    const { container } = await render(Privacy, { app });
    for (const key of ['pending_signout', 'gave_up']) expect(container.innerText).toContain(key);
  });

  it.each([
    ['ready', '/you'],
    ['signed_out', '/'],
    ['booting', '/'],
  ] as const)('lead back from %s to %s', async (phase, href) => {
    for (const Page of [Privacy, Safety]) {
      const { container, unmount } = await render(Page, { app: { phase } });
      expect(container.querySelector('header a')?.getAttribute('href')).toBe(href);
      await unmount();
    }
  });
});
