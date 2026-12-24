import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { ICONS } from '../../../src/lib/ui/icons.ts';
import ScreenHost from '../fixtures/ScreenHost.svelte';
import { expectNoOverflow, find, resetPage } from './look.ts';

const root = document.documentElement;
/** The notch, the status bar and the home bar of a phone. */
const COVERED = { top: 59, right: 20, bottom: 34, left: 20 };
const cover = (): void => {
  for (const [side, size] of Object.entries(COVERED))
    root.style.setProperty(`--sai-${side}`, `${size}px`);
};
afterEach(async () => {
  resetPage();
  scrollTo(0, 0);
  await page.viewport(414, 896);
});

describe('Screen', () => {
  it('has a title whose name cannot turn the words after it round', async () => {
    const { container, rerender } = await render(ScreenHost, { title: '\u{2069}\u{202E}Ana' });
    expect(find(container, 'h1').textContent).toBe('Ana');
    // A text of the app holds its names apart, and keeps doing so.
    await rerender({ title: 'Trip of \u{2068}Ana\u{2069}' });
    expect(find(container, 'h1').textContent).toBe('Trip of \u{2068}Ana\u{2069}');
  });

  it.each([true, false])('keeps clear of what the phone covers, with tabs %s', async (tabs) => {
    cover();
    const { container } = await render(ScreenHost, { tabs });
    const main = find(container, 'main');
    const inside = [...main.querySelectorAll('*')].map((one) => one.getBoundingClientRect());
    expect(inside.length).toBeGreaterThan(20);
    expect(Math.min(...inside.map((box) => box.left))).toBeGreaterThanOrEqual(COVERED.left);
    expect(Math.max(...inside.map((box) => box.right))).toBeLessThanOrEqual(
      innerWidth - COVERED.right,
    );
    expect(Math.min(...inside.map((box) => box.top + scrollY))).toBeGreaterThanOrEqual(COVERED.top);
    scrollTo(0, root.scrollHeight);
    const last = find(container, 'main > button').getBoundingClientRect();
    const end = tabs
      ? find(container, 'nav').getBoundingClientRect().top
      : innerHeight - COVERED.bottom;
    expect(last.bottom).toBeLessThan(end);
  });

  it('never leaves what has the focus under the bar of the tabs', async () => {
    cover();
    await page.viewport(390, 500);
    const { container } = await render(ScreenHost, { rows: 20 });
    const bar = find(container, 'nav').getBoundingClientRect().top;
    const links = [...container.querySelectorAll<HTMLElement>('main a')];
    expect(links).toHaveLength(21);
    for (const link of links) {
      link.focus();
      expect(document.activeElement).toBe(link);
      // Safari scrolls a moment later.
      await expect.poll(() => link.getBoundingClientRect().bottom).toBeLessThanOrEqual(bar);
    }
    for (const link of links.toReversed().slice(1)) {
      link.focus();
      expect(document.activeElement).toBe(link);
      await expect.poll(() => link.getBoundingClientRect().top).toBeGreaterThanOrEqual(COVERED.top);
    }
  });

  it('has a heading that can take the focus, and a way back with a name', async () => {
    const { container } = await render(ScreenHost);
    const heading = find(container, 'h1');
    heading.focus();
    expect(document.activeElement).toBe(heading);
    const back = find<HTMLAnchorElement>(container, 'main > header a');
    expect([back.pathname, back.getAttribute('aria-label')]).toEqual(['/', 'Back']);
    // A name in a title keeps its direction to itself.
    expect(find(heading, 'bdi').textContent).toBe('Lakeside cabin weekend');
  });

  it('has its title 12 px after the arrow', async () => {
    const { container } = await render(ScreenHost);
    const arrow = find(container, 'main > header path').getBoundingClientRect().right;
    const title = find(container, 'h1').getBoundingClientRect().left;
    // Half of the line of the arrow stands out.
    expect(Math.abs(title - arrow - 1 - 12)).toBeLessThanOrEqual(1.5);
  });

  it.each([
    [390, '100%'],
    [390, '200%'],
    [320, '100%'],
    [320, '200%'],
  ])('fits %i px with text at %s', async (width, size) => {
    await page.viewport(width, 664);
    root.style.fontSize = size;
    const { container } = await render(ScreenHost);
    expectNoOverflow(container);
    expect(root.scrollWidth).toBe(width);
  });
});

describe('TabBar', () => {
  it('shows the open tab by its icon and its weight, not by the color alone', async () => {
    const { container } = await render(ScreenHost);
    const [open, ...others] = [...container.querySelectorAll('nav a')];
    if (open === undefined) throw new Error('there are no tabs');
    expect(open.getAttribute('aria-current')).toBe('page');
    expect(others.map((tab) => tab.hasAttribute('aria-current'))).toEqual([false, false, false]);
    const icon = (tab: Element): string => find(tab, 'path').getAttribute('d') ?? '';
    expect(icon(open)).not.toBe(ICONS.groups);
    expect(others.map(icon)).toEqual([ICONS.friends, ICONS.activity, ICONS.you]);
    const weight = (tab: Element): string => getComputedStyle(tab).fontWeight;
    expect([weight(open), ...others.map(weight)]).toEqual(['700', '500', '500', '500']);
  });

  it('is as high as the screen keeps free for it', async () => {
    for (const size of ['100%', '200%']) {
      root.style.fontSize = size;
      const { container, unmount } = await render(ScreenHost);
      const bar = find(container, 'nav').getBoundingClientRect().height;
      const last = find(container, 'main');
      expect(Number.parseFloat(getComputedStyle(last).paddingBottom)).toBeGreaterThanOrEqual(bar);
      await unmount();
    }
  });

  it('keeps its tabs clear of what the phone covers', async () => {
    cover();
    const { container } = await render(ScreenHost);
    const tabs = [...container.querySelectorAll('nav a')].map((tab) => tab.getBoundingClientRect());
    expect(Math.min(...tabs.map((box) => box.left))).toBeGreaterThanOrEqual(COVERED.left);
    expect(Math.max(...tabs.map((box) => box.right))).toBeLessThanOrEqual(
      innerWidth - COVERED.right,
    );
    for (const box of tabs) expect(box.bottom).toBeLessThanOrEqual(innerHeight - COVERED.bottom);
  });
});
