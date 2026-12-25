import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Choice from '../../../src/lib/ui/Choice.svelte';
import Row from '../../../src/lib/ui/Row.svelte';
import Toggle from '../../../src/lib/ui/Toggle.svelte';
import { expectNoOverflow, find, resetPage, words } from './look.ts';

afterEach(resetPage);

describe('Choice', () => {
  const options = [
    { value: 'a', label: 'Same as the phone' },
    { value: 'b', label: 'Light' },
    { value: 'c', label: 'Dark' },
  ];
  const checked = (container: Element): string[] =>
    [...container.querySelectorAll<HTMLInputElement>('input:checked')].map(({ value }) => value);

  it('shows the one that is chosen, and tells which one is tapped', async () => {
    const onchoose = vi.fn();
    const { container, rerender } = await render(Choice, {
      ...{ label: 'Look', options, value: 'a', onchoose },
    });
    expect(checked(container)).toEqual(['a']);
    await expect.element(page.getByRole('radiogroup', { name: 'Look' })).toBeVisible();
    await userEvent.click(page.getByRole('radio', { name: 'Dark' }));
    expect(onchoose.mock.calls).toEqual([['c']]);
    await rerender({ value: 'c' });
    expect(checked(container)).toEqual(['c']);
    await rerender({ value: 'b' });
    expect(checked(container)).toEqual(['b']);
  });

  it('keeps two groups apart', async () => {
    const props = { label: 'Look', options, value: 'a', onchoose: vi.fn() };
    const one = await render(Choice, props);
    const two = await render(Choice, props);
    await userEvent.click(two.getByRole('radio', { name: 'Dark' }).last());
    expect(checked(one.container)).toEqual(['a']);
  });

  it('goes from one to the next with the keys', async () => {
    const onchoose = vi.fn();
    const { container } = await render(Choice, { label: 'Look', options, value: 'a', onchoose });
    find<HTMLInputElement>(container, 'input').focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(onchoose.mock.calls).toEqual([['b']]);
  });
});

describe('a switch that is at work', () => {
  it('stays as it is when it is tapped, and keeps the focus', async () => {
    const { container, rerender } = await render(Toggle, { label: 'Notices', checked: false });
    const input = find<HTMLInputElement>(container, 'input');
    input.focus();
    await rerender({ busy: true });
    expect(input.getAttribute('aria-busy')).toBe('true');
    input.click();
    await expect.poll(() => input.checked).toBe(false);
    expect(document.activeElement).toBe(input);
    await rerender({ busy: false });
    expect(input.hasAttribute('aria-busy')).toBe(false);
    input.click();
    await expect.poll(() => input.checked).toBe(true);
  });
});

describe('a row that leads out of the app', () => {
  it('opens beside it, and tells the other page nothing', async () => {
    const { container } = await render(Row, {
      ...{ href: '/licenses.txt', isOutside: true, children: words('Licenses') },
    });
    const link = find<HTMLAnchorElement>(container, 'a');
    expect([link.target, link.rel]).toEqual(['_blank', 'noopener noreferrer']);
    const inside = await render(Row, { href: '/you', children: words('You') });
    expect(find<HTMLAnchorElement>(inside.container, 'a').target).toBe('');
    // Nobody is sent away without knowing: a word for whoever hears the page, an icon for whoever sees it.
    const called = 'Licenses (opens outside Pitchkin)';
    await expect.element(page.getByRole('link', { name: called, exact: true })).toBeVisible();
    await expect.element(page.getByRole('link', { name: 'You', exact: true })).toBeVisible();
    const shape = (container: Element): string | null =>
      find(container, '.more path').getAttribute('d');
    expect(shape(container)).not.toBe(shape(inside.container));
    expectNoOverflow(container);
  });
});
