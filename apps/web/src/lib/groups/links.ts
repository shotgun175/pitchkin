// What the app does with the link of a group: it makes another one, turns it off, and writes it into a chat.
import type { Clock, PhoneOp, Rng } from '@pitchkin/engine';
import { withoutTurns } from '../i18n/format.ts';
import { t } from '../i18n/index.svelte.ts';
import { base } from './ops.ts';

/** The op that changes the link of a group. */
export type LinkOp = PhoneOp & { k: 'link.set' };

/**
 * Makes the op that gives a group another link. Nobody loses their place in the group by it.
 *
 * @param g The group.
 * @param from The secret that the phone knows; null while the link is off.
 * @param to The new one, or null to turn the link off.
 */
export function changeLinkOp(
  g: string,
  from: string | null,
  to: string | null,
  clock: Clock,
  rng: Rng,
): LinkOp {
  return { ...base(g, clock, rng), k: 'link.set', link: { from, to } };
}

/** Writes the text with which a link goes to somebody else. */
export const linkText = (group: string, link: string): string =>
  // The signs around a name that hold its direction are for the screen. A chat would add them to the link.
  withoutTurns(t('link.text', { group: { raw: group }, link: { raw: link } }));
