import { fromB64url } from '../ports/b64';

/** Where a phone takes push messages, and the keys that seal them for it. */
export type Subscription = { endpoint: string; p256dh: string; auth: string };

/** The longest address taken, in characters, before and after it is parsed. */
const MAX_ENDPOINT = 1_024;
/** The hosts of the push services, and the ends of those that give each phone a host. */
const HOSTS: ReadonlySet<string> = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
]);
const HOST_ENDS = ['push.apple.com', 'notify.windows.com'];

/** Says whether a host in lower case is a push service's. An end alone is no host, nor is an empty part. */
function isPushHost(host: string): boolean {
  if (HOSTS.has(host)) return true;
  const end = HOST_ENDS.find((each) => host.endsWith(`.${each}`));
  if (end === undefined) return false;
  const parts = host.slice(0, -end.length - 1).split('.');
  return parts.every((part) => /^[a-z0-9-]+$/.test(part));
}

/**
 * The address of a subscription as it is stored and called: what the parser makes of the text. Null when
 * it is not one of a known push service, so that the Worker can never be aimed at another address.
 */
export function endpointOf(text: string): string | null {
  if (text.length > MAX_ENDPOINT || !URL.canParse(text)) return null;
  const { protocol, hostname, port, username, password, href } = new URL(text);
  if (protocol !== 'https:' || port !== '' || username !== '' || password !== '') return null;
  return isPushHost(hostname) && href.length <= MAX_ENDPOINT ? href : null;
}

/** The bytes of a base64url text, or none when it is not one. */
function bytesOf(text: string): Uint8Array {
  try {
    return fromB64url(text);
  } catch {
    return new Uint8Array(0);
  }
}

/** Says whether the keys have the form that sealing needs: a point of 65 bytes and a secret of 16. */
export function keysFit({ p256dh, auth }: Pick<Subscription, 'p256dh' | 'auth'>): boolean {
  const point = bytesOf(p256dh);
  return point.byteLength === 65 && point[0] === 4 && bytesOf(auth).byteLength === 16;
}

/** Says whether a subscription may be stored and sent to. */
export function checkSubscription(s: Subscription): boolean {
  return endpointOf(s.endpoint) !== null && keysFit(s);
}
