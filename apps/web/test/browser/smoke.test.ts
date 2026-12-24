import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Counter from './fixtures/Counter.svelte';

it('renders a component with state and updates it', async () => {
  const screen = await render(Counter);
  const button = screen.getByRole('button', { name: 'Count is 0' });
  await expect.element(button).toBeVisible();
  await button.click();
  await expect.element(screen.getByText('Count is 1')).toBeVisible();
});

it('runs in a browser that has what the app cannot do without', () => {
  expect(navigator.locks).toBeDefined();
  expect(indexedDB).toBeDefined();
});

it('has the constants of the build', () => {
  expect(__PK_CONFIG__.env).toBe('dev');
  expect(__PK_PSEUDO__).toBe(true);
});
