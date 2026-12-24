import { afterEach, describe, expect, it, vi } from 'vitest';
import { i18n, LOCALES, negotiate, t } from '../../src/lib/i18n/index.svelte.ts';

const languages = (...wanted: string[]): void =>
  void vi.spyOn(navigator, 'languages', 'get').mockReturnValue(wanted);
afterEach(async () => {
  vi.restoreAllMocks();
  await i18n.use('en');
});

describe('negotiate', () => {
  it.each<[string[], string]>([
    [['en-XA', 'en'], 'en-XA'],
    [['EN-xa'], 'en-XA'],
    [['en-US', 'en-XA'], 'en'],
    [['fr-FR', 'en-XA'], 'en-XA'],
    [['fr-FR', 'de'], 'en'],
    [[], 'en'],
  ])('answers a browser that wants %j with %s', (browser, expected) => {
    expect(negotiate('auto', browser)).toBe(expected);
  });

  it('takes a choice, unless this build has not that language', () => {
    expect(negotiate('en-XA', ['en'])).toBe('en-XA');
    expect(negotiate('de' as 'en', ['en-XA'])).toBe('en-XA');
  });
});

describe('the language', () => {
  it('starts in English', () => {
    expect(LOCALES).toEqual(['en', 'en-XA']);
    expect(i18n.locale).toBe('en');
    expect(t('time.now')).toBe('just now');
  });

  it('follows the browser, loads its texts and tells the page', async () => {
    languages('en-XA');
    await i18n.use('auto');
    expect(i18n.locale).toBe('en-XA');
    expect(document.documentElement.lang).toBe('en-XA');
    expect(t('time.now')).toMatch(/^\[.*\]$/);
    await i18n.use('en');
    expect(document.documentElement.lang).toBe('en');
    expect(t('time.now')).toBe('just now');
  });

  it('is the one that was asked for last', async () => {
    await Promise.all([i18n.use('en-XA'), i18n.use('en')]);
    expect(i18n.locale).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });
});
