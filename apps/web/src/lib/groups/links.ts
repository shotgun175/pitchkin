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

/**
 * What a chat may take for an address: a scheme, a dot between two words of which the last could end the name of a
 * host, or four numbers. The end of a host has two letters or more, so "v2.0", "J.R." and "Trip no.3" are none.
 */
const ADDRESS = /:\/\/|[^\s.]\.[\p{L}\p{M}]{2}|\d\.\d+\.\d+\.\d/u;

/**
 * Says whether a chat may make a link of a name, or of a part of it. A sign that nobody sees may be dropped on
 * the way, and a browser reads some other dots as one.
 */
const isAddress = (name: string): boolean =>
  ADDRESS.test(
    name
      .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
      .normalize('NFKC')
      .replaceAll('\u3002', '.'),
  );

/**
 * Writes the text with which a link goes to somebody else. Whoever has the link may have named the group: a name
 * that is an address stays out, or it would be the first link in the chat, sent by somebody they trust.
 */
export function linkText(group: string, link: string): string {
  const text = isAddress(group)
    ? t('link.text_plain', { link: { raw: link } })
    : t('link.text', { group: { raw: group }, link: { raw: link } });
  // The signs around a name that hold its direction are for the screen. A chat would add them to the link.
  return withoutTurns(text);
}
