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

/** Languages that run from right to left, and the made-up one that does. */
const RIGHT_TO_LEFT = /^(?:ar|fa|he|ur)\b/;

let locale = $state<Locale>('en');
let region = $state('en');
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
  // A setting that was never made, or a browser that tells nothing, may give anything here.
  const wishes: unknown[] = [wanted, ...((browser as readonly string[] | null | undefined) ?? [])];
  for (const wish of wishes) {
    if (typeof wish !== 'string') continue;
    const whole = wish.toLowerCase();
    for (const name of [whole, whole.split('-')[0]]) {
      const found = LOCALES.find((one) => one.toLowerCase() === name);
      if (found !== undefined) return found;
    }
  }
  return 'en';
}

/** Says whether Intl takes a name; a browser may give one that it does not, such as en-US@posix. */
function isKnown(name: string): boolean {
  try {
    return Intl.getCanonicalLocales(name).length === 1;
  } catch {
    return false;
  }
}

/**
 * Finds how to write numbers and dates: the way of the phone where it has the language that is shown, so
 * that a phone set to British English does not get American dates. Any other way would not go with the words.
 */
function regionOf(shown: Locale, browser: readonly string[]): string {
  if (__PK_PSEUDO__ && shown === 'en-XA') return 'en';
  return browser.find((one) => one.toLowerCase().split('-')[0] === shown && isKnown(one)) ?? shown;
}

/** Changes the language, and stays with the old one when the new texts do not load. */
async function use(wanted: 'auto' | Locale): Promise<void> {
  calls += 1;
  const call = calls;
  const browser = (navigator.languages as readonly string[] | undefined) ?? [];
  const next = negotiate(wanted, browser);
  const load = LOADERS[next];
  let texts = ENGLISH;
  try {
    if (load !== undefined) texts = (await load()).default;
  } catch {
    return;
  }
  if (call !== calls) return;
  locale = next;
  region = regionOf(next, browser);
  catalog = texts;
  document.documentElement.lang = next;
  document.documentElement.dir = RIGHT_TO_LEFT.test(next) ? 'rtl' : 'ltr';
}

/** The language that is shown, the region whose numbers and dates go with it, and how to change them. */
export const i18n: {
  readonly locale: Locale;
  readonly region: string;
  use(wanted: 'auto' | Locale): Promise<void>;
} = {
  get locale() {
    return locale;
  },
  get region() {
    return region;
  },
  use,
};

/** Gives a text in pieces, for Msg.svelte. */
export const parts = (key: MessageKey, args: Args = {}): ReturnType<typeof formatParts> =>
  formatParts(textFor(key, catalog, ENGLISH), args, locale, region);

/**
 * Gives a text of the app, for a label, a title or a notice. In the page itself use Msg.svelte when a
 * person typed one of the arguments.
 *
 * @param key The key in messages/en.json.
 * @param args The arguments; what a person typed goes in as { raw }.
 * @returns The text.
 */
export function t(key: MessageKey, args: Args = {}): string {
  return format(textFor(key, catalog, ENGLISH), args, locale, region);
}
