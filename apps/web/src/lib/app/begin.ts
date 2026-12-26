import { peekSetting } from '../db/peek';
import { i18n } from '../i18n/index.svelte';
import type { App } from './app.svelte';
import { leave, type Go } from './leave.svelte';
import { watchInstall } from './install.svelte';
import { giveBack, watchLinks } from './links';
import { watchTaps } from './page';
import { useTheme } from './theme';
import { watchForms } from './typing';
import { update } from './update.svelte';

/** Says that a screen is there: from here on the app sees to its updates by itself, whatever else goes wrong. */
export const takeOver = (): void => {
  window.__pkAlive = true;
};

/**
 * Does what comes before the router. The secret of a link leaves the address first, so that nothing of the
 * app ever sees it there. A phone that is too old for the app, or blocks its storage, stays where floor.js
 * left it. It rejects only when this version cannot start at all; the page stays empty then.
 *
 * @param go Goes to a path of the app: that of a link that is opened later in the same tab, or of a notice.
 *   What it gives settles when the screen is there.
 * @param app Gives the app. It starts when the first screen is there (`+layout.svelte`), because a browser may
 *   hold the whole page at the first look into its storage, and nobody should see an empty one meanwhile.
 */
export async function begin(go: Go, app: () => App): Promise<void> {
  if (window.__pkFloor === false) await new Promise(() => undefined);
  watchLinks((path) => go(path));
  // Until the first screen is there floor.js may load the page again, for a newer version.
  window.__pkBack = () => giveBack();
  let running: App;
  try {
    watchForms();
    watchInstall();
    leave.start(go);
    watchTaps((path) => leave.to(path));
    running = app();
    update.start(running);
  } catch (error) {
    // This version cannot start. floor.js loads the page again as soon as there is a newer one.
    giveBack();
    throw error;
  }
  await Promise.all([
    peekSetting('theme').then(useTheme),
    peekSetting('language').then((language) => i18n.use(language)),
  ]);
}
