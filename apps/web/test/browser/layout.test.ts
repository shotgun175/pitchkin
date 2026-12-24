import { createRawSnippet } from 'svelte';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { leave } from '../../src/lib/app/leave.svelte';
import { hold } from '../../src/lib/app/update.svelte';
import Layout from '../../src/routes/+layout.svelte';
import { navigated } from './fixtures/navigation';

it('shows the question of a tap on a notice over every screen, until another one comes', async () => {
  const children = createRawSnippet(() => ({ render: () => '<h1>Activity</h1>' }));
  await render(Layout, { children } as never);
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
