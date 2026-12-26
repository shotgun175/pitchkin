import { SvelteMap } from 'svelte/reactivity';
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { App } from '../../src/lib/app/app.svelte';
import { leave, type Go } from '../../src/lib/app/leave.svelte';
import SigninPage from '../../src/routes/signin/+page.svelte';
import { ANA } from '../node/sync/helpers/phone';
import { navigated } from './fixtures/navigation';

// What the route gives to the screen: where the person came from, and the steps in the history.

let phase: SvelteMap<'now', App['phase']>;
let go: Mock<Go>;

beforeEach(() => {
  // The app of the page has no server here, so a test says itself when the person is in.
  phase = new SvelteMap([['now', 'signed_out']]);
  vi.spyOn(App.prototype, 'phase', 'get').mockImplementation(
    () => phase.get('now') ?? 'signed_out',
  );
  vi.spyOn(App.prototype, 'identity', 'get').mockImplementation(() =>
    phase.get('now') === 'ready' ? ANA : null,
  );
  go = vi.fn<Go>();
  leave.start(go);
  leave.arrived();
});
afterEach(() => vi.restoreAllMocks());

const heading = (name: string) => page.getByRole('heading', { level: 1, name });
const button = (name: string) => page.getByRole('button', { name, exact: true });
const from = (id: string | null, pathname: string): void =>
  navigated(false, { route: { id }, url: { pathname } });

it.each<[string, string, () => void]>([
  ['where they came from', '/g/one', () => from('/g/[id]', '/g/one')],
  ['the start after an invite, which has done its work', '/', () => from('/i/[id]', '/i/one')],
  ['the start when the app was opened here', '/', () => navigated(true)],
  ['the start after a path that no screen has', '/', () => from(null, '/nowhere')],
  [
    'where they came from, though the screen was opened from itself since',
    '/g/one',
    () => {
      from('/g/[id]', '/g/one');
      from('/signin', '/signin');
    },
  ],
])('leads whoever is in to %s', async (_where, path, come) => {
  await render(SigninPage);
  come();
  await expect.element(heading('Sign in')).toBeVisible();
  expect(go).not.toHaveBeenCalled();
  phase.set('now', 'ready');
  await vi.waitFor(() => expect(go.mock.calls).toEqual([[path, true]]));
});

it.each(['Forgot your password?', 'Use a recovery code'])(
  'gives a step an entry of its own, out of which each way back leads: %s',
  async (step) => {
    await render(SigninPage);
    const lengths = new Set<number>();
    for (const back of [
      () => Promise.resolve(history.back()),
      () => button('Back').click(),
      () => button('Sign in another way').click(),
    ]) {
      await button(step).click();
      await expect.element(heading(step)).toHaveFocus();
      expect(history.state).toMatchObject({ signin: expect.any(String) as string });
      lengths.add(history.length);
      await back();
      await expect.element(heading('Sign in')).toHaveFocus();
      await vi.waitFor(() => expect(history.state ?? {}).not.toHaveProperty('signin'));
    }
    // Each time the same one, or the way back would grow with every look.
    expect(lengths.size).toBe(1);
    expect(go).not.toHaveBeenCalled();
  },
);

it('takes the step out of the history before it leads on', async () => {
  await render(SigninPage);
  await button('Use a recovery code').click();
  await expect.element(heading('Use a recovery code')).toBeVisible();
  let hadStep: boolean | null = null;
  go.mockImplementation(() => (hadStep = 'signin' in ((history.state ?? {}) as object)));
  phase.set('now', 'ready');
  await vi.waitFor(() => expect(go).toHaveBeenCalledOnce());
  expect(hadStep).toBe(false);
});

it('opens a step again that was left, also with the way forward', async () => {
  await render(SigninPage);
  await button('Use a recovery code').click();
  await expect.element(heading('Use a recovery code')).toBeVisible();
  // Without an entry of its own this would lead out of the page of the test.
  expect(history.state).toMatchObject({ signin: 'code' });
  history.back();
  await expect.element(heading('Sign in')).toBeVisible();
  history.forward();
  await expect.element(heading('Use a recovery code')).toBeVisible();
  await button('Back').click();
  await expect.element(heading('Sign in')).toBeVisible();
});
