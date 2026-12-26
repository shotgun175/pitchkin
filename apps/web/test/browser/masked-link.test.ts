import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { i18n } from '../../src/lib/i18n/index.svelte';
import MaskedLink from '../../src/lib/ui/MaskedLink.svelte';
import { expectNoAxe } from './ui/axe';
import { expectNoOverflow, smallTargets } from './ui/look';

const SECRET = 'Sx9'.repeat(7) + '_';
const link = `https://pitchkin.example/g/01890a5d-ac96-774b-bcce-b302099a8057#${SECRET}`;
const button = (name: string) => page.getByRole('button', { name, exact: true });
/** All that a screen reader, a script or a person who looks can get of the page. */
const all = (): string => document.documentElement.outerHTML + document.title;

beforeEach(async () => {
  await i18n.use('en');
  // The timers alone, or the browser's own waits would stand still.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

it('is covered until somebody taps, also for a screen reader', async () => {
  const { container } = await render(MaskedLink, { link });
  expect(container.innerText).toContain('.../g/...');
  expect(all()).not.toContain(SECRET);
  expect(container.querySelector('[aria-hidden="true"]')?.textContent).toBe('.../g/...');
  await button('Show the link').click();
  expect(container.innerText).toContain(link);
  // As a text and nowhere else.
  for (const { name, value } of [...container.querySelectorAll('*')].flatMap((each) => [
    ...each.attributes,
  ]))
    expect(`${name}=${value}`).not.toContain(SECRET);
  expect(location.href).not.toContain(SECRET);
  vi.useRealTimers();
  expectNoOverflow(container);
  expect(smallTargets(container)).toEqual([]);
  await expectNoAxe(container);
});

it('is covered again after a minute', async () => {
  await render(MaskedLink, { link });
  await button('Show the link').click();
  await vi.advanceTimersByTimeAsync(59_900);
  expect(all()).toContain(SECRET);
  await vi.advanceTimersByTimeAsync(200);
  expect(all()).not.toContain(SECRET);
  await expect.element(button('Show the link')).toBeVisible();
});

it('is covered when the page is hidden, and stays so', async () => {
  await render(MaskedLink, { link });
  await button('Show the link').click();
  expect(all()).toContain(SECRET);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => expect(all()).not.toContain(SECRET));
});

it('is covered by the person', async () => {
  await render(MaskedLink, { link });
  await button('Show the link').click();
  await button('Hide the link').click();
  expect(all()).not.toContain(SECRET);
});

it('covers another link that comes in its place', async () => {
  const { rerender } = await render(MaskedLink, { link });
  await button('Show the link').click();
  const next = link.replace(SECRET, 'N'.repeat(22));
  await rerender({ link: next });
  expect(all()).not.toContain('N'.repeat(22));
  await button('Show the link').click();
  expect(all()).toContain('N'.repeat(22));
});
