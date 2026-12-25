import type { ClientInit } from '@sveltejs/kit/hooks';
import { goto } from '$app/navigation';
import { theApp } from './lib/app/app.svelte';
import { begin } from './lib/app/begin';

/**
 * Goes to a path. Before the router has its routes it refuses; then the address has the path already, and
 * the router begins there.
 */
const go = (path: string): Promise<void> =>
  // eslint-disable-next-line svelte/no-navigation-without-resolve -- the path is the address of a page that is open already
  goto(path).catch(() => undefined);

/** Runs before the router does. */
export const init: ClientInit = () => begin(go, theApp);
