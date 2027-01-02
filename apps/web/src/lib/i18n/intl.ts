// Money, days, times and numbers, written the way of the phone. Nothing else uses Intl.NumberFormat.
// A screen gives each function i18n.region, not i18n.locale, which is only the language of the words.
import { currencyExponent, formatMinor } from '@pitchkin/engine';
import WORDS from 'virtual:catalog/time';

/** Stands for what cannot be told, as in format.ts, so that one bad row does not stop the page. */
const NONE = '\u2026';
/** Making one of these takes far longer than using it, and a list shows many amounts. */
const moneyFormats = new Map<string, Intl.NumberFormat>();

/**
 * Writes an amount with every decimal of its currency.
 *
 * @param minor The amount in minor units.
 * @param currency The code of the currency.
 * @param locale The region.
 * @returns The amount, such as "$12.50". For a code that the table of currencies has not, the code and
 *   "\u2026": without its decimals any number could be a hundred times too much.
 */
export function formatMoney(minor: bigint, currency: string, locale: string): string {
  const exponent = currencyExponent(currency);
  if (exponent === null) return `${currency} ${NONE}`.trim();
  const name = `${locale} ${currency}`;
  let numbers = moneyFormats.get(name);
  if (numbers === undefined) {
    // The browser's own number of decimals differs for some currencies and would hide their cents.
    numbers = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: exponent,
      maximumFractionDigits: exponent,
    });
    moneyFormats.set(name, numbers);
  }
  // As a text, so that no amount becomes a float on the way.
  return numbers.format(formatMinor(minor, exponent) as Intl.StringNumericLiteral);
}

/** Writes a day, 'YYYY-MM-DD', which is the same day wherever the phone is, or "\u2026" when there is no such day. */
export function formatDay(day: string, locale: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  // Some browsers read February 30 as a day in March.
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) return NONE;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(date);
}

/** Writes the day of a time where the phone is, or "\u2026" when it is no time. */
export function formatDayOf(at: number, locale: string): string {
  if (Number.isNaN(new Date(at).getTime())) return NONE;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(at);
}

/**
 * Says when something was: "just now", "5 min. ago", and after an hour the date and the time.
 *
 * @param at The time, in milliseconds.
 * @param now The time now.
 * @param locale The region.
 * @returns The words, or "\u2026" when it is no time.
 */
export function formatWhen(at: number, now: number, locale: string): string {
  if (Number.isNaN(new Date(at).getTime())) return NONE;
  const minutes = Math.trunc((now - at) / 60_000);
  if (minutes === 0) {
    const [language = ''] = locale.split('-');
    const words = WORDS[locale] ?? WORDS[language] ?? WORDS['en'];
    const text = words?.['time.now'];
    return typeof text === 'string' ? text : '';
  }
  if (minutes > 0 && minutes < 60)
    return new Intl.RelativeTimeFormat(locale, { style: 'short' }).format(-minutes, 'minute');
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at);
}

/** Gives the name of a language in that language, or its code where the browser does not know it. */
export const nameOfLanguage = (locale: string): string =>
  new Intl.DisplayNames([locale], { type: 'language' }).of(locale) ?? locale;

/** Lists some currencies by the names a region gives them, in the order of those names. */
export function currencyNames(
  codes: Iterable<string>,
  locale: string,
): { code: string; name: string }[] {
  const names = new Intl.DisplayNames(locale, { type: 'currency' });
  const { compare } = new Intl.Collator(locale);
  return [...codes]
    .map((code) => ({ code, name: names.of(code) ?? code }))
    .sort((a, b) => compare(a.name, b.name));
}

/** Writes a number that counts things. */
export function formatCount(n: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(n);
}
