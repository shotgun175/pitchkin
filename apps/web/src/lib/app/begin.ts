import { peekSetting } from '../db/peek';
import { i18n } from '../i18n/index.svelte';
import type { App } from './app.svelte';
import { leave } from './leave.svelte';
import { watchLinks } from './links';
import { watchTaps } from './page';
import { watchForms } from './typing';
import { update } from './update.svelte';

/**
 * Does what comes before the router. The secret of a link leaves the address first, so that nothing of the
 * app ever sees it there. A phone that is too old for the app, or blocks its storage, stays where floor.js
 * left it. This never rejects: the router would not start then, and the page stay empty.
 *
 * @param go Goes to a path of the app: that of a link that is opened later in the same tab, or of a notice.
 * @param app Gives the app, which goes on starting while the router does.
 */
export async function begin(go: (path: string) => void, app: () => App): Promise<void> {
  if (window.__pkFloor === false) await new Promise(() => undefined);
  watchLinks(go);
  watchForms();
  leave.start(go);
  watchTaps((path) => leave.to(path));
  const running = app();
  // First of all: whatever goes wrong after this, a newer version can still reach the page.
  update.start(running);
  await i18n.use(await peekSetting('language'));
  void running.start();
}
