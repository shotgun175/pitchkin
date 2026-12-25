// The languages by name, and which of them to show. The service worker uses this file too: it takes nothing
// from the page or from Svelte.

export type MessageKey = keyof typeof import('./messages/en.json');
export type Locale = 'en' | 'en-XA';

/**
 * Finds the language to show.
 *
 * @param wanted The choice of the person, or auto.
 * @param browser The languages of the browser, the best one first.
 * @param known The languages of the build.
 * @returns The first of them that the app has, exactly or by its first part, and otherwise English.
 */
export function pickLocale(
  wanted: 'auto' | Locale,
  browser: readonly string[],
  known: readonly Locale[],
): Locale {
  // A setting that was never made, or a browser that tells nothing, may give anything here.
  const wishes: unknown[] = [wanted, ...((browser as readonly string[] | null | undefined) ?? [])];
  for (const wish of wishes) {
    if (typeof wish !== 'string') continue;
    const whole = wish.toLowerCase();
    for (const name of [whole, whole.split('-')[0]]) {
      const found = known.find((one) => one.toLowerCase() === name);
      if (found !== undefined) return found;
    }
  }
  return 'en';
}
