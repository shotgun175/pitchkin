import { createSubscriber } from 'svelte/reactivity';

/** A link to a group or an invite, whose secret opens it. */
export type Link = { kind: 'group' | 'invite'; id: string; secret: string };

const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
/** The path and the fragment of our links; the lengths are part of what makes one. */
const SHAPE = `/(?:g/(?<group>${ID})#(?<key>[\\w-]{22})|i/(?<invite>[\\w-]{22}|owner)#(?<code>[\\w-]{43}))(?![\\w-])`;
const WHOLE = new RegExp(`^${SHAPE}$`);

/** The link that an expression found. */
function linkOf(found: RegExpExecArray | null): Link | null {
  const { group, key, invite, code } = found?.groups ?? {};
  if (group !== undefined && key !== undefined) return { kind: 'group', id: group, secret: key };
  if (invite !== undefined && code !== undefined)
    return { kind: 'invite', id: invite, secret: code };
  return null;
}

/**
 * Finds the first of our links in a text, such as a message that somebody copied.
 *
 * @param text Any text.
 * @param origins Where our links lead, without a slash at the end.
 */
export function parseLink(text: string, origins: readonly string[]): Link | null {
  const sites = origins.map((origin) => origin.replace(/[^\w]/g, '\\$&')).join('|');
  return linkOf(new RegExp(`(?:${sites})${SHAPE}`).exec(text));
}

/**
 * Reads the link a page was opened with and takes its secret out of the address, so that the address bar,
 * the history of the tab and whatever starts later never have it. Any fragment goes, whatever it is.
 */
export function takeLink(loc: Location, hist: History): Link | null {
  const [address = '', ...rest] = loc.href.split('#');
  if (rest.length === 0) return null;
  const link = linkOf(WHOLE.exec(`${loc.pathname}#${rest.join('#')}`));
  // The whole address, because a path that starts with two slashes would be read as another site.
  hist.replaceState(hist.state, '', address);
  return link;
}

/** The path of a link, without its secret. */
export const linkPath = ({ kind, id }: Link): string => `/${kind === 'group' ? 'g' : 'i'}/${id}`;

/** The link of a group. */
export const groupUrl = (origin: string, id: string, secret: string): string =>
  `${origin}/g/${id}#${secret}`;

/** The link of an invite. */
export const inviteUrl = (origin: string, id: string, secret: string): string =>
  `${origin}/i/${id}#${secret}`;

let link: Link | null = null;
let changed = (): void => undefined;
const subscribe = createSubscriber((update) => {
  changed = update;
  return () => (changed = () => undefined);
});
/** Puts a link in place of the last one, and tells the screen that shows it. */
function change(next: Link | null): void {
  link = next;
  changed();
}

/** The link that was opened, until its screen is done with it. It is in memory only, but for `giveBack`. */
export const opened: { readonly link: Link | null; put(l: Link): void; clear(): void } = {
  get link() {
    subscribe();
    return link;
  },
  put: change,
  clear: () => change(null),
};

/**
 * Puts the secret of the link that is open back into the address. Only for the moment before the page loads
 * again: whatever starts then takes it out first of all, and else the link would be lost.
 */
export function giveBack(hist: History = history): void {
  if (link === null) return;
  hist.replaceState(hist.state, '', `${linkPath(link)}#${link.secret}`);
}

/** The page whose address is watched. */
type Page = {
  location: Location;
  history: History;
  listen: (kind: 'popstate' | 'hashchange', fn: () => void) => void;
};

/**
 * Takes the link a page was opened with, and every other one that is opened in the same tab later. It has
 * to run before the router starts: then it hears of a new address first, and the router never sees a secret.
 *
 * @param go Goes to the path of a later link.
 * @param page The page, which is this one unless a test says otherwise.
 */
export function watchLinks(
  go: (path: string) => void,
  page: Page = { location, history, listen: (kind, fn) => addEventListener(kind, fn) },
): void {
  const take = (): boolean => {
    const next = takeLink(page.location, page.history);
    if (next !== null) opened.put(next);
    return next !== null;
  };
  take();
  for (const kind of ['popstate', 'hashchange'] as const)
    page.listen(kind, () => {
      if (take()) go(page.location.pathname);
    });
}
