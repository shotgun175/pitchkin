import type { SyncConfig } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import { reconcilePush, subscriptionBody } from '../../../src/lib/push/reconcile';

const ENDPOINT = 'https://push.example.com/send/abc';
/** The start of the endpoint's SHA-256 in base64url, worked out with another tool. */
const EP = 'gn8Jwdur_v3Iayam';

/** The settings of a sync. */
const config = (subscribed: boolean, ep: string | null, fp = 'key-1'): SyncConfig => ({
  vapid: { key: 'key', fp },
  push: { fp, subscribed, ep },
  min_version: '0.0.0',
  notices: [],
});
const browser = { endpoint: ENDPOINT, keyFp: 'key-1' };

describe('what to do about push on every open', () => {
  it.each([
    ['nothing changed', config(true, EP), browser, true, 'keep'],
    ['the server has none', config(false, null), browser, true, 'send'],
    ['the server has another one', config(true, 'A'.repeat(16)), browser, true, 'send'],
    ['the key changed', config(true, EP, 'key-2'), browser, true, 'resubscribe'],
    ['the browser lost it', config(true, EP), null, true, 'resubscribe'],
    ['nobody ever had one', config(false, null), null, true, 'resubscribe'],
    ['notices are off and the server has one', config(true, EP), browser, false, 'clear'],
    ['notices are off everywhere', config(false, null), browser, false, 'none'],
    ['notices are off and nobody has one', config(false, null), null, false, 'none'],
  ] as const)('%s', async (_name, cfg, there, wanted, expected) => {
    expect(await reconcilePush(cfg, there, wanted)).toBe(expected);
  });

  it('sends the address and the keys of a subscription, and nothing else', () => {
    const keys = { p256dh: 'p', auth: 'a' };
    const json = { endpoint: ENDPOINT, expirationTime: null, keys: { ...keys, other: 'x' } };
    expect(subscriptionBody(json)).toEqual({ endpoint: ENDPOINT, keys });
  });
});
