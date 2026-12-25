import type { PushSubscriptionBody, SyncConfig } from '@pitchkin/engine';

/** The part of Web Crypto used here; a browser, a Worker and Node all have it. */
declare const crypto: {
  readonly subtle: { digest(name: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer> };
};
declare const TextEncoder: new () => { encode(text: string): Uint8Array };

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** The name a sync gives a push address or a public key: the first 16 base64url letters of its SHA-256. */
export async function shortName(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const bits = [...new Uint8Array(digest, 0, 12)]
    .map((byte) => byte.toString(2).padStart(8, '0'))
    .join('');
  return (bits.match(/.{6}/g) ?? []).map((six) => LETTERS.charAt(Number.parseInt(six, 2))).join('');
}

/**
 * What to do about push on every open and after every sign-in: make a new subscription, send the one the
 * browser has, delete the server's, or nothing. It goes by what the browser and the last sync say, never
 * by what a push service answered.
 */
export async function reconcilePush(
  cfg: SyncConfig,
  browser: { endpoint: string; keyFp: string } | null,
  wanted: boolean,
): Promise<'keep' | 'send' | 'resubscribe' | 'clear' | 'none'> {
  const { subscribed, ep } = cfg.push;
  if (!wanted) return subscribed ? 'clear' : 'none';
  if (browser === null || browser.keyFp !== cfg.vapid.fp) return 'resubscribe';
  return subscribed && ep === (await shortName(browser.endpoint)) ? 'keep' : 'send';
}

/** What the server takes of a subscription: its address and its two keys. A browser gives more. */
export function subscriptionBody(subscription: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}): PushSubscriptionBody {
  const { endpoint, keys } = subscription;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}
