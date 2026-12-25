import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import {
  canPromptInstall,
  installHint,
  promptInstall,
  watchInstall,
} from '../../../src/lib/app/install.svelte';
import { i18n } from '../../../src/lib/i18n/index.svelte';
import InstallHelp from '../../../src/lib/ui/InstallHelp.svelte';
import { expectNoAxe } from '../ui/axe';
import { expectNoOverflow, find } from '../ui/look';

/** Has the browser offer to install the app, and gives how often it asked the person. */
function offer(): { event: Event; prompt: ReturnType<typeof vi.fn> } {
  const prompt = vi.fn(() => Promise.resolve({ outcome: 'accepted' }));
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt });
  window.dispatchEvent(event);
  return { event, prompt };
}

let rest: () => void;
beforeEach(async () => {
  await i18n.use('en');
  rest = watchInstall();
});
afterEach(() => {
  rest();
  Reflect.deleteProperty(navigator, 'standalone');
});

describe('the way to the Home Screen', () => {
  it.each([
    ['ios', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)', 5],
    ['ios', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5],
    ['none', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0],
    ['android', 'Mozilla/5.0 (Linux; Android 16; Pixel 9)', 5],
    ['none', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0],
  ] as const)('is %s for %s with %i fingers', (hint, userAgent, maxTouchPoints) => {
    expect(installHint({ userAgent, maxTouchPoints })).toBe(hint);
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
    expect(installHint({ userAgent, maxTouchPoints })).toBe('none');
  });

  it("keeps the browser's own offer for the button, and takes it once", async () => {
    await promptInstall();
    const { event, prompt } = offer();
    expect(event.defaultPrevented).toBe(true);
    expect(canPromptInstall()).toBe(true);
    await promptInstall();
    await promptInstall();
    expect(prompt).toHaveBeenCalledOnce();
    expect(canPromptInstall()).toBe(false);
  });

  it('forgets the offer once the app is there', () => {
    offer();
    window.dispatchEvent(new Event('appinstalled'));
    expect(canPromptInstall()).toBe(false);
  });

  it('is offered no more in the tab from which the app was installed', () => {
    const android = { userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9)', maxTouchPoints: 5 };
    expect(installHint(android)).toBe('android');
    window.dispatchEvent(new Event('appinstalled'));
    expect(installHint(android)).toBe('none');
  });

  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15';
  const PIXEL = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36';
  it.each([
    ['Facebook', 'safari', `${IPHONE} Mobile/22F76 [FBAN/FBIOS;FBAV/500.0;FBDV/iPhone17,1]`],
    ['Messenger', 'safari', `${IPHONE} Mobile/22F76 [FBAN/MessengerForiOS;FBAV/500.0]`],
    ['Messenger', 'chrome', `${PIXEL} Chrome/140.0 Mobile Safari/537.36 [FB_IAB/Orca-Android;]`],
    ['Instagram', 'safari', `${IPHONE} Mobile/22F76 Instagram 390.0 (iPhone17,1; iOS 18_5)`],
    ['TikTok', 'safari', `${IPHONE} Mobile/22F76 musical_ly_39.1.0 JsSdk/2.0 NetType/WIFI`],
    ['some app', 'chrome', `${PIXEL.replace(')', '; wv)')} Version/4.0 Chrome/140.0`],
    ['no app', 'ios', `${IPHONE} Version/18.5 Mobile/15E148 Safari/604.1`],
    ['no app, but Chrome', 'ios', `${IPHONE} CriOS/140.0 Mobile/15E148 Safari/604.1`],
    ['no app', 'android', `${PIXEL} Chrome/140.0 Mobile Safari/537.36`],
  ])('inside %s begins with %s', (_, hint, userAgent) => {
    expect(installHint({ userAgent, maxTouchPoints: 5 })).toBe(hint);
  });
});

describe('the steps to the Home Screen', () => {
  const props = { open: true, isWaiting: false, isGuest: true };
  const steps = (): (string | undefined)[] =>
    [...document.querySelectorAll('dialog li')].map((each) => each.textContent?.trim());

  it('of an iPhone are three, and end with the link of the group', async () => {
    const { container } = await render(InstallHelp, { ...props, hint: 'ios', onclose: vi.fn() });
    await expect.element(page.getByRole('dialog')).toBeVisible();
    expect(steps()).toEqual([
      "Tap Share in your browser's bar.",
      'Scroll down and tap "Add to Home Screen".',
      'Tap "Add".',
    ]);
    const words = find(container, 'dialog').textContent;
    expect(words).toContain('Open Pitchkin from the Home Screen and paste the group link there.');
    expect(words).not.toContain('Stay here');
    expectNoOverflow(find(container, 'dialog'));
    await expectNoAxe(container);
  });

  it('begin with what waits, and tell an account to sign in', async () => {
    await render(InstallHelp, {
      ...{ ...props, hint: 'ios', isWaiting: true, isGuest: false, onclose: vi.fn() },
    });
    const first = document.querySelector('dialog .content > p');
    expect(first?.textContent).toBe(
      "Changes that haven't been sent don't move to the Home Screen app. Stay here until they are sent.",
    );
    await expect
      .element(page.getByText('Open Pitchkin from the Home Screen and sign in there.'))
      .toBeVisible();
  });

  it('of Android are those of the menu, or the question of the browser', async () => {
    const onclose = vi.fn();
    const { rerender } = await render(InstallHelp, { ...props, hint: 'android', onclose });
    expect(steps()[0]).toBe("Open your browser's menu.");
    await expect.element(page.getByRole('button', { name: 'Got it' })).toBeVisible();
    await rerender({ open: false });
    const { prompt } = offer();
    await rerender({ open: true });
    expect(steps()).toEqual([]);
    await new Promise((done) => setTimeout(done, 450));
    await page.getByRole('button', { name: 'Add to Home screen' }).click();
    expect(prompt).toHaveBeenCalledOnce();
    expect(onclose).toHaveBeenCalledOnce();
  });
});
