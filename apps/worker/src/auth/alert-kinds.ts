import type { SECURITY_ALERT_KINDS } from '@pitchkin/engine';

/** An event that the other devices of its account are told of. */
export type AlertKind = (typeof SECURITY_ALERT_KINDS)[number];

/**
 * Where the alert of each kind stands among those of its account. A new kind has to choose.
 *
 * 'epoch' is for what ends every other session of the account. Such an alert takes the addresses of the
 * phones along that the same write signs out, is due at once, and goes before every other alert of the
 * account, the one that was made first before the next. Only that tells a person who was locked out, so
 * nothing else may stand there: whoever is inside the account can make any of the other kinds as often
 * as the day's limits allow, and each of them would hold it up.
 *
 * 'usual' is everything else: after the alerts above, and due a minute later for each alert of the
 * account that waits. A sign-in that takes a device over by a secret that was replaced is of this kind
 * too. It takes the addresses along, since whoever has the device now can change the one it holds, but
 * anybody who knows the password makes as many of those as of any other sign-in.
 *
 * How many alerts of the first kind can wait for one account: each needs another device that is signed
 * in, and makes itself the only one that is. So a device has to sign in between two of them, which the
 * limits of a day allow 20 times with the password and 20 times with a passkey, and once with each
 * recovery code that is left: 41 and the codes, before CAP_SCALE.
 */
export const ALERT_KINDS = {
  'device.signin': 'usual',
  'password.changed': 'epoch',
  'code.used': 'usual',
  'passkey.added': 'usual',
  'passkey.removed': 'usual',
  'codes.regenerated': 'usual',
  'email.changed': 'usual',
  'email.removed': 'usual',
  'devices.signout_all': 'epoch',
  merge: 'usual',
  'delete.started': 'usual',
  'email.revealed': 'usual',
  deactivated: 'epoch',
} as const satisfies Record<AlertKind, 'epoch' | 'usual'>;

/** What the statement that queues an alert takes for each: 1 at the front, 2 for a device taken over. */
export const alertMode = (kind: AlertKind, own: boolean): 0 | 1 | 2 =>
  ALERT_KINDS[kind] === 'epoch' ? 1 : own ? 2 : 0;
