import type { ClientInit, HandleClientError } from '@sveltejs/kit/hooks';
import { goto } from '$app/navigation';
import { theApp } from './lib/app/app.svelte';
import { begin } from './lib/app/begin';
import { failKind } from './lib/app/failed';
import { log } from './lib/ports/logger';

/**
 * Goes to a path. Before the router has its routes it refuses; then the address has the path already, and
 * the router begins there.
 */
const go = (path: string, isInstead = false): Promise<void> =>
  // eslint-disable-next-line svelte/no-navigation-without-resolve -- the path is the address of a page that is open already
  goto(path, { replaceState: isInstead }).catch(() => undefined);

/** Runs before the router does. */
export const init: ClientInit = () => begin(go, theApp);

/** Tells the error screen why it is there, and the console no word of it: an error may hold what was typed. */
export const handleError: HandleClientError = (caught) => {
  const why = failKind(caught);
  if (why !== 'nowhere') log('screen_failed');
  return { why };
};
