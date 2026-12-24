import type { ClientInit } from '@sveltejs/kit/hooks';
import { goto } from '$app/navigation';
import { theApp } from './lib/app/app.svelte';
import { watchLinks } from './lib/app/links';
import { peekSetting } from './lib/db/peek';
import { i18n } from './lib/i18n/index.svelte';

/**
 * Runs before the router does. The secret of a link leaves the address before anything else happens, so
 * that nothing of the app ever sees it there. A phone that is too old for the app stays where floor.js
 * left it.
 */
export const init: ClientInit = async () => {
  if (window.__pkFloor === false) await new Promise(() => undefined);
  // eslint-disable-next-line svelte/no-navigation-without-resolve -- the path is the address of a page that is open already
  watchLinks((path) => void goto(path));
  await i18n.use(await peekSetting('language'));
  void theApp().start();
};
