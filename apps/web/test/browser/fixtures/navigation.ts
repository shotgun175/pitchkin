// The router of SvelteKit for a component that hears of it, since the tests of components run without one.
import { onMount } from 'svelte';

/** What the router says of the way to a screen: nothing before the first one. */
type Way = { from: object | null };

const told = new Set<(way: Way) => void>();

/** Calls a function after each screen, for as long as the component is there. */
export const afterNavigate = (tell: (way: Way) => void): void =>
  onMount(() => {
    told.add(tell);
    return () => told.delete(tell);
  });

/** Tells the components that the router has shown a screen, which is not the first one unless it says so. */
export const navigated = (isFirst = false): void =>
  told.forEach((tell) => tell({ from: isFirst ? null : {} }));
