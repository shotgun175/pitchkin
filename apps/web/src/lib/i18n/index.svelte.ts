// The words of the app, in the language of the phone or the one that was chosen.
import ENGLISH from 'virtual:catalog/en';
import { format, formatParts, textFor, type Args, type Compiled } from './format.ts';

export type MessageKey = keyof typeof import('./messages/en.json');
export type Locale = 'en' | 'en-XA';

/** English is part of the app. The others load when somebody wants them. */
const LOADERS: Partial<Record<Locale, () => Promise<{ default: Record<string, Compiled> }>>> =
  __PK_PSEUDO__ ? { 'en-XA': () => import('virtual:catalog/en-XA') } : {};

/** The languages of this build. */
export const LOCALES: readonly Locale[] = ['en', ...(Object.keys(LOADERS) as Locale[])];

let locale = $state<Locale>('en');
let catalog = $state.raw(ENGLISH);
/** Counts the calls of use(), so that an earlier one that loads slowly does not win. */
let calls = 0;

/**
 * Finds the language to show.
 *
 * @param wanted The choice of the person, or auto.
 * @param browser The languages of the browser, the best one first.
 * @returns The first of them that the app has, exactly or by its first part, and otherwise English.
 */
export function negotiate(wanted: 'auto' | Locale, browser: readonly string[]): Locale {
  const wishes = wanted === 'auto' ? browser : [wanted, ...browser];
  for (const wish of wishes) {
    const whole = wish.toLowerCase();
    for (const name of [whole, whole.split('-')[0]]) {
      const found = LOCALES.find((one) => one.toLowerCase() === name);
      if (found !== undefined) return found;
    }
  }
  return 'en';
}

/** Changes the language, and stays with the old one when the new texts do not load. */
async function use(wanted: 'auto' | Locale): Promise<void> {
  calls += 1;
  const call = calls;
  const next = negotiate(wanted, navigator.languages);
  const load = LOADERS[next];
  let texts = ENGLISH;
  try {
    if (load !== undefined) texts = (await load()).default;
  } catch {
    return;
  }
  if (call !== calls) return;
  locale = next;
  catalog = texts;
  document.documentElement.lang = next;
}

/** The language that is shown, and how to change it. */
export const i18n: { readonly locale: Locale; use(wanted: 'auto' | Locale): Promise<void> } = {
  get locale() {
    return locale;
  },
  use,
};

/** Gives a text in pieces, for Msg.svelte. */
export const parts = (key: MessageKey, args: Args = {}): ReturnType<typeof formatParts> =>
  formatParts(textFor(key, catalog, ENGLISH), args, locale);

/**
 * Gives a text of the app, for a label, a title or a notice. In the page itself use Msg.svelte when a
 * person typed one of the arguments.
 *
 * @param key The key in messages/en.json.
 * @param args The arguments; what a person typed goes in as { raw }.
 * @returns The text.
 */
export function t(key: MessageKey, args: Args = {}): string {
  return format(textFor(key, catalog, ENGLISH), args, locale);
}
