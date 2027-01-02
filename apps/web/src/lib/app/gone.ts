import type { GoneReason } from '@pitchkin/engine';
import type { GoneGroup, Settings } from '../db/settings';
import { ownerOf, type Identity, type OutboxItem } from '../sync';

/** What a round, a sign-in or a change left behind, to work out the list of groups that left. */
export type Left = {
  list: readonly GoneGroup[];
  /** Whose list it is. */
  owner: Identity | null;
  /** Who was here before, and the names of the groups then. */
  before: { identity: Identity | null; names: ReadonlyMap<string, string> };
  /** Who is here now. */
  me: Identity | null;
  /** Why some of the groups left, as far as the server said so. */
  gone: ReadonlyMap<string, GoneReason>;
  /** The groups on the phone now. */
  here: ReadonlySet<string>;
  items: readonly OutboxItem[];
  now: number;
};

/** How long and how many groups are remembered. */
const LIFE = 30 * 86_400_000;
const MOST = 20;
/** What a queued item may say of how its group left. */
const REASONS: ReadonlySet<string> = new Set<GoneReason>([
  'purged',
  'signed_out',
  'link_reset',
  'claimed',
  'removed',
  'unknown',
]);

/** Says whether whoever is here now may read what the one before had: the same one, or a guest who signed in. */
export const isSamePerson = (before: Identity | null, now: Identity | null): boolean =>
  before === null || now === null
    ? before === now
    : before.tag === now.tag && (before.account === null || before.account === now.account);

/** How a group left, as one of its items says. */
const reasonIn = (items: readonly OutboxItem[], g: string): GoneReason =>
  (items.find((item) => item.g === g && REASONS.has(item.reason ?? ''))?.reason ??
    'unknown') as GoneReason;

/**
 * Works out the groups that are no longer on this phone, newest first. The list is one person's: nobody
 * who comes later reads the names on it, or hears that there was a group. A group with changes that were not
 * sent stays on it for as long as they are here and may be of whoever is, so that they can be found.
 */
export function goneAfter(o: Left): Pick<Settings, 'goneGroups' | 'goneOf'> {
  const { me, here, items, now } = o;
  const kept = new Set(
    items
      .filter((item) => item.reason !== 'identity')
      // The groups that left have no name of this person any more, so there is none to compare.
      .filter((item) => me === null || ownerOf(item, me, new Map()) !== 'other')
      .map(({ g }) => g),
  );
  const list = new Map<string, GoneGroup>();
  const isTheirs = isSamePerson(o.owner, me);
  for (const entry of o.list) {
    // One without a name is there for its changes only: it may be from before anybody could say who is here.
    if (isTheirs && entry.name !== null) list.set(entry.id, entry);
    else if (kept.has(entry.id)) list.set(entry.id, { ...entry, name: null });
  }
  const add = (id: string, name: string | null, why: GoneReason): void => {
    if (!list.has(id)) list.set(id, { id, name, why, at: now });
  };
  if (me === null) for (const g of kept) add(g, null, reasonIn(items, g));
  else if (isSamePerson(o.before.identity, me))
    for (const [id, name] of o.before.names)
      if (!here.has(id)) add(id, name === '' ? null : name, o.gone.get(id) ?? 'unknown');

  const all = [...list.values()].filter(({ id }) => !here.has(id)).sort((a, b) => b.at - a.at);
  const newest = new Set(all.slice(0, MOST).filter(({ at }) => now - at < LIFE));
  return { goneGroups: all.filter((entry) => newest.has(entry) || kept.has(entry.id)), goneOf: me };
}
