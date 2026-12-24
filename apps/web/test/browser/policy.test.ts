import { afterEach, describe, expect, it } from 'vitest';
import tt from '../../static/tt.js?url';
import { cspDirectives } from '../../config/csp';
import { flavorFrom } from '../../config/flavor';
import { closeFrames, openFrame, runScript, type Frame } from './frame';

/** A page of its own, where a script can note that it ran. */
type Page = Frame & { ran?: number };

/** Puts the script rules of the app's policy into a page that has tt.js. */
async function guard(page: Page): Promise<void> {
  await runScript(page, tt);
  const { 'script-src': sources = [], 'require-trusted-types-for': types = [] } = cspDirectives(
    flavorFrom({}),
  );
  const meta = page.document.createElement('meta');
  meta.httpEquiv = 'content-security-policy';
  meta.content = `script-src '${sources.join("' '")}'; require-trusted-types-for '${types.join()}'`;
  page.document.head.append(meta);
}

/** Runs a form, and gives what happened when the timers of the page are through. */
async function outcome(page: Page, form: (page: Page) => unknown): Promise<number | undefined> {
  try {
    form(page);
  } catch {
    // Some browsers refuse at once, others when the time comes.
  }
  await new Promise((done) => page.setTimeout(done, 50));
  return page.ran;
}

afterEach(closeFrames);

/** The forms that ui-lint passes because something else stops them; its test names each. */
const FORMS: [string, (page: Page) => unknown][] = [
  ['setTimeout with a name', (page) => page.setTimeout('window.ran = 1', 1)],
  [
    'setTimeout under another name',
    (page) => {
      const later = page.setTimeout.bind(page);
      later('window.ran = 1', 1);
    },
  ],
];

describe('the policy of the app', () => {
  it.each(FORMS)('stops %s, which runs without it', async (_, form) => {
    expect(await outcome((await openFrame()) as Page, form)).toBe(1);
    const page = (await openFrame()) as Page;
    await guard(page);
    expect(await outcome(page, form)).toBeUndefined();
    expect(page.__pkCsp['require-trusted-types-for']).toBeGreaterThan(0);
  });
});
