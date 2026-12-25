import { peekSetting } from '../db/peek';
import { i18n } from '../i18n/index.svelte';
import type { App } from './app.svelte';
import { watchLinks } from './links';

/**
 * Does what comes before the router. The secret of a link leaves the address first, so that nothing of the
 * app ever sees it there. A phone that is too old for the app, or blocks its storage, stays where floor.js
 * left it. This never rejects: the router would not start then, and the page stay empty.
 *
 * @param go Goes to the path of a link that is opened later in the same tab.
 * @param app Gives the app, which goes on starting while the router does.
 */
export async function begin(go: (path: string) => void, app: () => App): Promise<void> {
  if (window.__pkFloor === false) await new Promise(() => undefined);
  watchLinks(go);
  await i18n.use(await peekSetting('language'));
  void app().start();
}
