// The router of SvelteKit for a component that hears of it, since the tests of components run without one.
import { onMount } from 'svelte';

const told = new Set<() => void>();

/** Calls a function after each screen, for as long as the component is there. */
export const afterNavigate = (tell: () => void): void =>
  onMount(() => {
    told.add(tell);
    return () => told.delete(tell);
  });

/** Tells the components that the router has shown a screen. */
export const navigated = (): void => told.forEach((tell) => tell());
