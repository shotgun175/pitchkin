// What the frame of the app shows: the screen of the route, or one of its own.
import type { Phase } from './app.svelte';
import { linkPath, opened } from './links';

/** A screen of the frame, or that of the `route`. */
export type View = 'route' | 'welcome' | Exclude<Phase, 'ready' | 'signed_out'>;

/** The tabs, by their path. */
const TABS = ['/', '/friends', '/activity', '/you'];
/** Whatever else is of use only to somebody who is here, beside the tabs and what lies below `/you`. */
const OTHERS = ['/new'];

/** Pages that are the same for everybody. Whoever needs one must not wait until the app has started. */
const FIXED = ['/privacy', '/help/safety'];

/** Says whether a screen is about the person who is here, so that nobody else can use it. */
const needsSomebody = (path: string): boolean =>
  TABS.includes(path) ||
  OTHERS.includes(path) ||
  (path.startsWith('/you/') && path !== '/you/about');

/**
 * Says what to show.
 *
 * @param phase The phase of the app.
 * @param path The path of the address.
 * @param isKept Whether the session ended while somebody typed into the screen, which then stays.
 * @param hasCodes Whether the screen has recovery codes, which nobody can show again: it stays until the
 *   person is done with them, also when the phone was signed out from elsewhere at that moment.
 */
export function viewOf(phase: Phase, path: string, isKept: boolean, hasCodes = false): View {
  if (hasCodes) return 'route';
  if (phase === 'signed_out') return needsSomebody(path) && !isKept ? 'welcome' : 'route';
  if (phase === 'booting' && FIXED.includes(path)) return 'route';
  return phase === 'ready' ? 'route' : phase;
}

/** The tab that a path belongs to, for the screens that have the bar of the tabs; null for the others. */
export function tabOf(path: string): string | null {
  // A group is opened from the list, and that is the way back.
  if (/^\/g\/[^/]+$/.test(path)) return '/';
  return TABS.includes(path) ? path : null;
}

/**
 * Where the way out of a screen leads: to a path, or to the group whose link is open. The person has not decided
 * about that one yet, and its secret is in no address any more, so that no other way leads back to it.
 */
export const outTo = (path: string): string =>
  opened.link?.kind === 'group' ? linkPath(opened.link) : path;

/** Where the arrow of a screen leads that everybody can read: to You, or to the start for who has no You. */
export const backFrom = (phase: Phase): string => outTo(phase === 'ready' ? '/you' : '/');
