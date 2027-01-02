import type { Leave } from './leave.svelte';
import { opened } from './links';
import { isHeld } from './update.svelte';

/** What it needs of a way that the router is about to take. */
type Way = {
  from: { url: URL } | null;
  to: { url: URL } | null;
  willUnload: boolean;
  cancel: () => void;
};

/**
 * Stops every way that leads from the recovery codes, such as the way back, and asks first: nobody can show
 * them again. For a page that is closed or loads again only the browser itself can ask, where it does.
 *
 * @param way The way that the router is about to take.
 * @param leave The way out of the screens, which asks.
 */
export function guardCodes(way: Way, leave: Pick<Leave, 'isGoing' | 'ask'>): void {
  if (leave.isGoing || !isHeld('codes')) return;
  way.cancel();
  if (way.willUnload || way.to === null) return;
  const { pathname } = way.to.url;
  // The same invite once more: it has made the account already, and leads nowhere else.
  if (pathname === way.from?.url.pathname) opened.clear();
  else leave.ask(pathname);
}
