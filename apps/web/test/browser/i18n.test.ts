import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatCount, formatDay, formatMoney, formatWhen } from '../../src/lib/i18n/intl.ts';
import type { MessageKey } from '../../src/lib/i18n/locale.ts';
import { addTexts, i18n, LOCALES, negotiate, t } from '../../src/lib/i18n/index.svelte.ts';
import { LANGUAGES } from '../node/i18n/languages.ts';

/** Languages that the app will never have: no language has these names. */
const UNKNOWN = 'xx';
const OTHER = 'zz-ZZ';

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
    [[OTHER, 'en-XA'], 'en-XA'],
    [[OTHER, UNKNOWN], 'en'],
    [[], 'en'],
  ])('answers a browser that wants %j with %s', (browser, expected) => {
    expect(negotiate('auto', browser)).toBe(expected);
  });

  it('takes a choice, unless this build has not that language', () => {
    expect(negotiate('en-XA', ['en'])).toBe('en-XA');
    expect(negotiate(UNKNOWN as 'en', ['en-XA'])).toBe('en-XA');
  });

  it.each([null, undefined, 3, {}])('takes %j, a choice that is none, as auto', (wanted) => {
    expect(negotiate(wanted as never, ['en-XA'])).toBe('en-XA');
  });

  it.each([undefined, null, [null, 3, 'en-XA']])('answers a browser that says %j', (browser) => {
    expect(negotiate('auto', browser as never)).toBe(Array.isArray(browser) ? 'en-XA' : 'en');
  });
});

describe('a text that comes with a screen', () => {
  it('is there once it was added', () => {
    const key = 'added.later' as MessageKey;
    expect(() => t(key)).toThrow('there is no text with the key added.later');
    addTexts({ 'added.later': ['Hi ', { a: 'name' }] });
    expect(t(key, { name: 'Bo' })).toBe('Hi Bo');
  });
});

describe('the language', () => {
  it('stands when the browser tells none', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(undefined as never);
    await i18n.use('auto');
    expect([i18n.locale, i18n.region]).toEqual(['en', 'en']);
  });

  it('starts in English', () => {
    expect(LOCALES).toEqual(LANGUAGES);
    expect(i18n.locale).toBe('en');
    expect(t('time.now')).toBe('just now');
  });

  it('follows the browser, loads its texts and tells the page', async () => {
    languages('en-XA');
    await i18n.use('auto');
    expect(i18n.locale).toBe('en-XA');
    expect(document.documentElement.lang).toBe('en-XA');
    expect(document.documentElement.dir).toBe('ltr');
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

describe('the region', () => {
  const NOON = Date.UTC(2026, 2, 8, 12);

  it.each<[string[], string, string, string, string]>([
    [['en-GB', 'en'], 'en-GB', '8 March 2026', '123,456', 'US$1.00'],
    [['en-IN'], 'en-IN', '8 March 2026', '1,23,456', '$1.00'],
    [['en-US'], 'en-US', 'March 8, 2026', '123,456', '$1.00'],
    // No texts in the language of the phone: its numbers would not go with the English words.
    [[UNKNOWN], 'en', 'March 8, 2026', '123,456', '$1.00'],
    [[OTHER, 'en-GB', 'en-US'], 'en-GB', '8 March 2026', '123,456', 'US$1.00'],
    // Chrome on Linux may give a name that Intl does not take.
    [['en-US@posix'], 'en', 'March 8, 2026', '123,456', '$1.00'],
    [['en-US@posix', 'en-GB'], 'en-GB', '8 March 2026', '123,456', 'US$1.00'],
    [[], 'en', 'March 8, 2026', '123,456', '$1.00'],
  ])('of a browser that wants %j is %s', async (browser, region, day, count, money) => {
    languages(...browser);
    await i18n.use('auto');
    expect(i18n.locale).toBe('en');
    expect(i18n.region).toBe(region);
    expect(formatDay('2026-03-08', i18n.region)).toBe(day);
    expect(formatCount(123_456, i18n.region)).toBe(count);
    expect(formatMoney(100n, 'USD', i18n.region)).toBe(money);
    expect(formatWhen(NOON, NOON, i18n.region)).toBe('just now');
  });

  it('is the one of the phone when a person chose the language too', async () => {
    languages(OTHER, 'en-GB');
    await i18n.use('en');
    expect(i18n.region).toBe('en-GB');
  });

  it('of the made-up language is plain English', async () => {
    languages('en-XA', 'en-GB');
    await i18n.use('auto');
    expect([i18n.locale, i18n.region]).toEqual(['en-XA', 'en']);
  });
});
