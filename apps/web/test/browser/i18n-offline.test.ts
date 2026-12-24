import { expect, it, vi } from 'vitest';
import { i18n, t } from '../../src/lib/i18n/index.svelte.ts';

// The module fails while it loads, as it does without a network.
vi.mock('virtual:catalog/en-XA', () => ({
  get default() {
    throw new Error('no network');
  },
}));

it('stays as it is when the texts of another language do not load', async () => {
  await i18n.use('en');
  await expect(import('virtual:catalog/en-XA')).rejects.toThrow();
  await i18n.use('en-XA');
  expect(i18n.locale).toBe('en');
  expect(document.documentElement.lang).toBe('en');
  expect(t('time.now')).toBe('just now');
});
