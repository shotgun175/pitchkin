import type { ClientInit } from '@sveltejs/kit/hooks';
import { goto } from '$app/navigation';
import { theApp } from './lib/app/app.svelte';
import { begin } from './lib/app/begin';

/** Runs before the router does. */
export const init: ClientInit = () =>
  // eslint-disable-next-line svelte/no-navigation-without-resolve -- the path is the address of a page that is open already
  begin((path) => void goto(path), theApp);
