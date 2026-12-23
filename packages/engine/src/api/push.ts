import * as v from 'valibot';
import type { AccountEventKind } from './events';
import { opaque } from './fields';

/**
 * What a push message carries: a security alert with its event and the label of the device behind
 * it, or a message to the owner. It holds no name of a group or a person and no amount, and the
 * phone turns it into words.
 */
export type PushPayload =
  { v: 1; k: 'security'; e: AccountEventKind; l: string } | { v: 1; k: 'owner'; m: string };

/** The longest push address taken, in characters. */
const MAX_ENDPOINT = 1_024;
/** More than the longest key a subscription holds: 65 bytes as base64url take 87 characters. */
const MAX_KEY = 128;

/** A push subscription as the browser gives it; the Worker checks its host and its keys' bytes. */
export const PushSubscriptionSchema = v.strictObject(
  {
    endpoint: opaque(MAX_ENDPOINT),
    keys: v.strictObject({ p256dh: opaque(MAX_KEY), auth: opaque(MAX_KEY) }, 'type'),
  },
  'type',
);
/** A push subscription. */
export type PushSubscriptionBody = v.InferOutput<typeof PushSubscriptionSchema>;
