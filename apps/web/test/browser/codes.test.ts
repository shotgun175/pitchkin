import { parseWith, RecoverySchema } from '@pitchkin/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { codesText } from '../../src/lib/auth/codes-file';
import Codes from '../../src/lib/ui/Codes.svelte';
import { expectNoAxe } from './ui/axe';
import { expectNoOverflow, find, resetPage, smallTargets, THEMES, useTheme } from './ui/look';

const CODES = Array.from({ length: 10 }, (_, i) => `ABCD-EFGH-JKMN-PQR${i}`);
const AT = new Date(2026, 11, 25, 12).getTime();
const TEXT = codesText('Ana', CODES, __PK_CONFIG__.origin, AT);

const ondone = vi.fn();
const copied = vi.fn<(text: string) => Promise<void>>();
beforeEach(() => {
  ondone.mockReset();
  copied.mockReset().mockResolvedValue();
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(copied);
});
afterEach(() => {
  resetPage();
  vi.restoreAllMocks();
});

const show = (): ReturnType<typeof render> =>
  render(Codes, { name: 'Ana', codes: CODES, at: AT, ondone });
const button = (name: string) => page.getByRole('button', { name, exact: true });
const link = () => page.getByRole('link', { name: 'Download as text' });
const input = (fill: string): HTMLInputElement =>
  find<HTMLInputElement>(document.body, `input[autocomplete="${fill}"]`);

describe('the screen with the recovery codes', () => {
  it('shows all ten as the field for one takes them, and says that it is now or never', async () => {
    await show();
    const shown = [...document.querySelectorAll('ol li')].map((each) => each.textContent.trim());
    expect(shown).toEqual(CODES);
    for (const code of shown)
      expect(parseWith(RecoverySchema.entries.code, code)).toMatchObject({ ok: true, value: code });
    await expect.element(page.getByText(/^These codes are the only way back in/)).toBeVisible();
    await expect.element(page.getByText(/and you see them only now\.$/)).toBeVisible();
    await expect.element(page.getByText(/^A screenshot goes to your photo library/)).toBeVisible();
  });

  it('has the ways to save them in their order, and does nothing by itself', async () => {
    await show();
    const names = [...document.querySelectorAll('main button, main a, main [role="switch"]')].map(
      (each) => each.closest('label')?.textContent.trim() ?? each.textContent.trim(),
    );
    expect(names).toEqual([
      ...['Save to your password manager', 'Download as text', 'Copy', 'I saved them', 'Done'],
    ]);
    expect(find(document.body, 'main [data-kind="main"]').textContent).toContain(
      'password manager',
    );
    expect(copied).not.toHaveBeenCalled();
    expect(document.querySelector('[role="status"] p')).toBeNull();
  });

  it('goes on only once the person says that they saved them', async () => {
    await show();
    await expect.element(button('Done')).toBeDisabled();
    (button('Done').element() as HTMLElement).click();
    expect(ondone).not.toHaveBeenCalled();
    const saved = page.getByRole('switch', { name: 'I saved them' });
    await saved.click();
    await saved.click();
    await expect.element(button('Done')).toBeDisabled();
    await saved.click();
    await button('Done').click();
    expect(ondone).toHaveBeenCalledOnce();
  });

  it('copies all of them with a word on what they are, and says so', async () => {
    await show();
    await button('Copy').click();
    expect(copied.mock.calls).toEqual([[TEXT]]);
    // It is read out, too: each code opens the account by itself.
    await expect
      .element(page.getByRole('status').filter({ hasText: 'Copied' }))
      .toHaveTextContent(
        'Copied. Now paste the codes somewhere safe. They stay in the clipboard, where your other devices may see them.',
      );
    // Nothing that only touches the codes counts as having saved them.
    await expect.element(button('Done')).toBeDisabled();
  });

  it('says so when the browser copied nothing', async () => {
    copied.mockRejectedValue(new Error('no'));
    await show();
    await button('Copy').click();
    await expect.element(page.getByText(/^Your browser didn't let us copy them/)).toBeVisible();
    await expect.element(page.getByText(/^Copied/)).not.toBeInTheDocument();
  });

  it('gives a file with the same text, which is gone with the screen', async () => {
    const { unmount } = await show();
    await expect.element(link()).toHaveAttribute('download', 'pitchkin-recovery-codes.txt');
    const { href } = link().element() as HTMLAnchorElement;
    expect(await (await fetch(href)).text()).toBe(TEXT);
    link()
      .element()
      .addEventListener('click', (event) => event.preventDefault());
    await link().click();
    await expect
      .element(page.getByText('Look for pitchkin-recovery-codes.txt in your downloads.'))
      .toBeVisible();
    await unmount();
    await expect(fetch(href)).rejects.toThrow();
  });

  it('offers them to the password manager beside the login, and sends them nowhere', async () => {
    await show();
    expect(input('username').value).toBe('Recovery codes (Ana)');
    expect(input('new-password').value).toBe(CODES.join(' '));
    expect(input('new-password').type).toBe('password');
    const before = location.href;
    const old = input('new-password');
    let isStopped = false;
    const hear = (event: SubmitEvent): void => void (isStopped = event.defaultPrevented);
    addEventListener('submit', hear, { once: true });
    await button('Save to your password manager').click();
    await expect
      .element(page.getByText(/^If your phone asked to save them, say yes/))
      .toBeVisible();
    expect(isStopped).toBe(true);
    expect(location.href).toBe(before);
    // Some browsers ask only once the field is gone; the next tap needs one again.
    expect(old.isConnected).toBe(false);
    expect(input('new-password').value).toBe(CODES.join(' '));
  });

  it('can be used by everybody', async () => {
    const { container } = await show();
    for (const theme of THEMES) {
      useTheme(theme);
      await expectNoAxe(container);
    }
    expect(smallTargets(container)).toEqual([]);
    document.documentElement.style.fontSize = '200%';
    expectNoOverflow(container);
  });
});
