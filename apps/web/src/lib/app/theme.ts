// The look that a person chose, as the page and the bar of the browser around it show it.
import type { Settings } from '../db/defaults';
import { TOKENS, type ThemeName } from '../ui/tokens';

/** Says whether a look is one of ours, and not that of the phone or whatever else is stored. */
const isChosen = (look: string): look is ThemeName => look === 'light' || look === 'dark';

/**
 * Shows the app in a look. The styles follow the phone until the page says otherwise. The bar of the browser
 * goes by two tags of app.html, one for each look of the phone, so both get the color of the chosen one.
 */
export function useTheme(look: Settings['theme']): void {
  const { dataset } = document.documentElement;
  if (isChosen(look)) dataset['theme'] = look;
  else delete dataset['theme'];
  for (const bar of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const own = bar.media.includes('dark') ? 'dark' : 'light';
    bar.content = TOKENS.bg[isChosen(look) ? look : own];
  }
}
