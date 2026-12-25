// What a phone says when a push message comes, as plain functions of the message.
import type { SECURITY_ALERT_KINDS } from '@pitchkin/engine';
import TEXTS from 'virtual:catalog/push';
import { format, textFor, type Args } from '../i18n/format';
import type { Locale, MessageKey } from '../i18n/locale';

/** A notice of the phone. */
export type Notice = {
  title: string;
  body: string;
  /** Notices with the same tag stand in for each other, so that nobody finds ten of one kind. */
  tag: string;
  /** Where a tap leads. It is always one of ours, and never a text of the message. */
  path: string;
};

/** The languages of this build. */
export const NOTICE_LOCALES = Object.keys(TEXTS) as Locale[];

/** The text of each kind of alert. */
// i18n-lint key: noticeFor gives each of them the device, and notice.test.ts writes them out
const SECURITY = {
  'device.signin': 'push.security.device.signin',
  'password.changed': 'push.security.password.changed',
  'code.used': 'push.security.code.used',
  'passkey.added': 'push.security.passkey.added',
  'passkey.removed': 'push.security.passkey.removed',
  'codes.regenerated': 'push.security.codes.regenerated',
  'email.changed': 'push.security.email.changed',
  'email.removed': 'push.security.email.removed',
  'devices.signout_all': 'push.security.devices.signout_all',
  merge: 'push.security.merge',
  'delete.started': 'push.security.delete.started',
  'email.revealed': 'push.security.email.revealed',
  deactivated: 'push.security.deactivated',
} as const satisfies Record<(typeof SECURITY_ALERT_KINDS)[number], MessageKey>;

/** Says whether an alert is one that this version has a text for. */
const isKnown = (kind: unknown): kind is keyof typeof SECURITY =>
  typeof kind === 'string' && Object.hasOwn(SECURITY, kind);

/**
 * Turns a push message into what the phone shows. An iPhone takes the permission away from an app that
 * gets a message and shows nothing, so there is a notice for whatever comes, and this never throws.
 *
 * @param payload The message; anything at all.
 * @param locale The language.
 */
export function noticeFor(payload: unknown, locale: Locale): Notice {
  const make = (key: MessageKey, args: Args, tag: string, path: string): Notice => {
    const english = TEXTS['en'] ?? {};
    // i18n-lint key: SECURITY has all of its keys, and notice.test.ts writes each of them out
    const body = format(textFor(key, TEXTS[locale] ?? english, english), args, locale);
    return { title: 'Pitchkin', body, tag, path };
  };
  const { v, k, e, l, m } = (payload ?? {}) as Record<string, unknown>;
  if (v === 1 && k === 'security' && isKnown(e) && typeof l === 'string')
    return make(SECURITY[e], { device: { raw: l } }, `security-${e}`, '/activity');
  if (v === 1 && k === 'owner' && typeof m === 'string')
    return make('push.owner', { code: { raw: m } }, 'owner', '/');
  return make('push.activity', {}, 'activity', '/');
}
