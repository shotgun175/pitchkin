import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import SheetHost from '../fixtures/SheetHost.svelte';
import { expectNoAxe } from './axe.ts';
import { expectNoOverflow, find, resetPage, smallTargets, THEMES, useTheme } from './look.ts';

afterEach(resetPage);

/** Opens the sheet of the fixture by a tap. */
async function openSheet(props: { long?: boolean } = {}) {
  const onclose = vi.fn();
  const { container } = await render(SheetHost, { onclose, ...props });
  const opener = find(container, 'button');
  const dialog = find<HTMLDialogElement>(container, 'dialog');
  expect(dialog.open).toBe(false);
  await userEvent.click(opener);
  await expect.poll(() => dialog.open).toBe(true);
  await Promise.all(dialog.getAnimations().map((one) => one.finished));
  return { container, onclose, opener, dialog };
}

describe('Sheet', () => {
  it.each(THEMES)('can be used by everybody in the %s theme', async (theme) => {
    useTheme(theme);
    const { container, dialog } = await openSheet();
    expect(dialog.matches(':modal')).toBe(true);
    await expect.element(dialog).toHaveAccessibleName('Join as Ana?');
    await expectNoAxe(container);
    expect(smallTargets(container)).toEqual([]);
    expectNoOverflow(dialog);
  });

  it('starts at its title, keeps the focus inside and gives it back', async () => {
    const { opener, dialog, onclose } = await openSheet();
    expect(document.activeElement).toBe(find(dialog, 'h2'));
    for (let step = 0; step < 8; step += 1) {
      await userEvent.tab();
      const active = document.activeElement;
      // Between the last control and the first the focus may be on the browser itself, never on the page.
      expect(active === document.body || dialog.contains(active)).toBe(true);
      expect(active).not.toBe(opener);
    }
    await userEvent.keyboard('{Escape}');
    await expect.poll(() => dialog.open).toBe(false);
    expect(onclose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it('closes by its cross, and by a tap on the page behind, once each', async () => {
    const { opener, dialog, onclose } = await openSheet();
    await userEvent.click(find(dialog, 'button[aria-label="Close"]'));
    await expect.poll(() => dialog.open).toBe(false);
    expect(onclose).toHaveBeenCalledTimes(1);
    await userEvent.click(opener);
    await expect.poll(() => dialog.open).toBe(true);
    await userEvent.click(document.documentElement, { position: { x: 20, y: 20 }, force: true });
    await expect.poll(() => dialog.open).toBe(false);
    expect(onclose).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(opener);
  });

  it('stays open for a tap inside, and for one that only ends on the page behind', async () => {
    const { dialog, onclose } = await openSheet();
    await userEvent.click(find(dialog, 'p'));
    find(dialog, 'p').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(dialog.open).toBe(true);
    expect(onclose).not.toHaveBeenCalled();
  });

  it('says nothing when the caller closes it', async () => {
    const { dialog, onclose, opener } = await openSheet();
    await userEvent.click(find(dialog, '.actions button:last-child'));
    await expect.poll(() => dialog.open).toBe(false);
    expect(onclose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  });

  it('scrolls inside itself, below the status bar, and keeps its cross in view', async () => {
    document.documentElement.style.setProperty('--sai-top', '59px');
    document.documentElement.style.setProperty('--sai-bottom', '34px');
    const { dialog } = await openSheet({ long: true });
    const box = dialog.getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(59);
    expect(box.bottom).toBe(innerHeight);
    expect(dialog.scrollHeight).toBeGreaterThan(dialog.clientHeight);
    dialog.scrollTop = dialog.scrollHeight;
    const cross = find(dialog, 'button[aria-label="Close"]').getBoundingClientRect();
    expect(cross.top).toBeGreaterThanOrEqual(box.top);
    const last = find(dialog, '.actions button:last-child').getBoundingClientRect();
    expect(last.bottom).toBeLessThanOrEqual(innerHeight - 34);
    expect(document.scrollingElement?.scrollTop).toBe(0);
  });
});
