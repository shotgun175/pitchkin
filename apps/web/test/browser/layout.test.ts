import { createRawSnippet } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { App, theApp } from '../../src/lib/app/app.svelte';
import { leave } from '../../src/lib/app/leave.svelte';
import { hold } from '../../src/lib/app/update.svelte';
import Layout from '../../src/routes/+layout.svelte';
import { navigated } from './fixtures/navigation';
import { page as address } from './fixtures/state.svelte';

const activity = (): Promise<unknown> => {
  const children = createRawSnippet(() => ({
    render: () => '<main><h1 tabindex="-1">Activity</h1></main>',
  }));
  return render(Layout, { children } as never);
};
const start = vi.spyOn(App.prototype, 'start');
beforeEach(() => {
  // The app of the page has no server here, and its first screens are for nobody in particular.
  vi.spyOn(App.prototype, 'phase', 'get').mockReturnValue('signed_out');
  start.mockReset().mockResolvedValue();
  address.url.pathname = '/privacy';
});
// The start comes a moment after the screen, and belongs to the test that showed it.
afterEach(() => vi.waitFor(() => expect(start).toHaveBeenCalledOnce()));

it('shows the question of a tap on a notice over every screen, until another one comes', async () => {
  await activity();
  await expect.element(page.getByRole('heading', { name: 'Activity' })).toBeVisible();
  const go = vi.fn();
  leave.start(go);
  // The page of the test has no path of ours, so this is always another screen.
  leave.to('/you');
  expect(go).not.toHaveBeenCalled();
  navigated();
  expect(go.mock.calls).toEqual([['/you']]);

  const letGo = hold('typing');
  leave.to('/you');
  const question = page.getByRole('dialog', { name: 'Leave this screen?' });
  await expect.element(question).toBeVisible();
  navigated();
  await expect.element(question).not.toBeInTheDocument();
  letGo();
});

it('gives the focus to the heading of every screen but the first', async () => {
  await activity();
  const heading = page.getByRole('heading', { name: 'Activity' });
  await expect.element(heading).toBeVisible();
  navigated(true);
  await expect.element(heading).not.toHaveFocus();
  navigated();
  await expect.element(heading).toHaveFocus();
  expect(theApp().phase).toBe('signed_out');
});

it('shows the frame around the screen of the address', async () => {
  address.url.pathname = '/you';
  await activity();
  await expect.element(page.getByRole('heading', { name: 'Pitchkin' })).toBeVisible();
  address.url.pathname = '/help/safety';
  await expect.element(page.getByRole('heading', { name: 'Activity' })).toBeVisible();
});

it.each(['seen', 'in the background'])(
  'starts the app once the browser has had its turn to draw the first screen, on a page that is %s',
  async (where) => {
    const state = where === 'seen' ? 'visible' : 'hidden';
    const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    const order: string[] = [];
    // Nothing is drawn on a page that nobody sees, and the browser never calls back there.
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((draw) => {
      if (state === 'hidden') return 0;
      setTimeout(() => {
        order.push('drawn');
        draw(0);
      }, 50);
      return 1;
    });
    start.mockImplementation(() => {
      order.push(document.querySelector('h1')?.textContent ?? 'nothing');
      return Promise.resolve();
    });
    await activity();
    expect(order).toEqual([]);
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(order).toEqual(state === 'visible' ? ['drawn', 'Activity'] : ['Activity']);
    seen.mockRestore();
    frame.mockRestore();
  },
);
