import { encryptNotification } from '@block65/webcrypto-web-push';
import type { Clock } from '@pitchkin/engine';
import { importJWK, SignJWT, type JWK } from 'jose';
import type { Config } from '../env';
import type { Subscription } from '../push/subscription';
import { systemSend, UpstreamError, type Send } from './upstream';

/** What a push service said; status 0 when it could not be reached in time, or not at all. */
export type SendAnswer = { status: number; retryAfter: number | null } | { status: 0 };

/** Sends push messages. */
export interface PushSender {
  /**
   * Seals a message for one subscription and hands it to its push service.
   *
   * @throws {UpstreamError} vapid_key when it cannot be signed, which is never the phone's fault.
   */
  send(
    to: Subscription,
    body: Uint8Array,
    o: { ttl: number; urgency: 'normal' | 'high'; topic: string },
  ): Promise<SendAnswer>;
}

/** How long a push service may take, in milliseconds. */
const TIMEOUT_MS = 10_000;
/** How long a signature is good for, in seconds, and how long it is used, in milliseconds. */
const JWT_SECONDS = 12 * 3_600;
const REUSE_MS = 11 * 3_600_000;

/** How many signatures an isolate keeps. A phone chooses the origin, so there is no end of them. */
const MAX_SIGNATURES = 20;

/** The signatures of this isolate, by the origin of the push service, the one used last at the end. */
const signatures = new Map<string, { header: Promise<string>; until: number }>();
/** The key that signs, by its text: reading it is the slow part. */
let signer: { text: string; key: ReturnType<typeof importJWK> } | null = null;

/** Reads the key that signs, once in an isolate. */
function signerOf({ vapidPrivateKey: text }: Config): ReturnType<typeof importJWK> {
  if (signer?.text === text) return signer.key;
  const read = async (): ReturnType<typeof importJWK> =>
    importJWK(JSON.parse(text) as JWK, 'ES256');
  const made = { text, key: read() };
  signer = made;
  made.key.catch(() => {
    if (signer === made) signer = null;
  });
  return made.key;
}

/** Signs who sends, for one push service. */
async function sign(cfg: Config, origin: string, now: number): Promise<string> {
  try {
    const key = await signerOf(cfg);
    const jwt = await new SignJWT({
      aud: origin,
      exp: Math.floor(now / 1_000) + JWT_SECONDS,
      sub: cfg.vapidSubject,
    })
      .setProtectedHeader({ typ: 'JWT', alg: 'ES256' })
      .sign(key);
    return `vapid t=${jwt}, k=${cfg.vapidPublicKey}`;
  } catch {
    // The words of the error can quote the key.
    throw new UpstreamError('vapid_key');
  }
}

/** The signature for a push service: one is made for all sends to it, those under way at once included. */
function authorization(cfg: Config, origin: string, now: number): Promise<string> {
  const known = signatures.get(origin);
  signatures.delete(origin);
  if (known !== undefined && now < known.until) {
    signatures.set(origin, known);
    return known.header;
  }
  const made = { header: sign(cfg, origin, now), until: now + REUSE_MS };
  signatures.set(origin, made);
  if (signatures.size > MAX_SIGNATURES) {
    const [oldest = ''] = signatures.keys();
    signatures.delete(oldest);
  }
  made.header.catch(() => {
    if (signatures.get(origin) === made) signatures.delete(origin);
  });
  return made.header;
}

/** The seconds a service asks to wait: it gives a number, or a date as HTTP writes one. */
function retryAfterOf({ headers }: Response, now: number): number | null {
  const text = headers.get('Retry-After') ?? '';
  if (/^\d{1,9}$/.test(text)) return Number(text);
  const at = /^[A-Z][a-z]{2}, \d/.test(text) ? Date.parse(text) : Number.NaN;
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now) / 1_000));
}

/** Web Push: sealed for the phone alone (RFC 8291), and signed with the key of this environment (RFC 8292). */
export function webPush(cfg: Config, clock: Clock, send: Send = systemSend): PushSender {
  return {
    send: async ({ endpoint, p256dh, auth }, body, { ttl, urgency, topic }) => {
      const now = clock.now();
      const signed = await authorization(cfg, new URL(endpoint).origin, now);
      try {
        const to = { endpoint, expirationTime: null, keys: { p256dh, auth } };
        // The text has its full length already, and the library's own padding would add to it.
        const sealed = await encryptNotification(to, body, { pad: false });
        const answer = await send(endpoint, {
          method: 'POST',
          headers: {
            Authorization: signed,
            TTL: String(ttl),
            Urgency: urgency,
            Topic: topic,
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
          },
          body: sealed,
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        // Nothing reads it, and a body left open holds its connection.
        await answer.body?.cancel();
        return { status: answer.status, retryAfter: retryAfterOf(answer, now) };
      } catch {
        // Its words can quote the address.
        return { status: 0 };
      }
    },
  };
}
