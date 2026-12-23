import type { Subscription } from '../../src/push/subscription';
import type { PushSender, SendAnswer } from '../../src/ports/push-sender';
import { fromB64url } from '../../src/ports/b64';

/** The keys of the worked example in RFC 8291, Appendix A. */
export const RFC = {
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  privateKey: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  message:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  text: 'When I grow up, I want to be a watermelon',
};

/** A subscription at an address, with the keys of the example. */
export const subscriptionAt = (endpoint: string): Subscription => ({
  endpoint,
  p256dh: RFC.p256dh,
  auth: RFC.auth,
});

/** What a push service was asked to deliver. */
export type Sent = {
  to: Subscription;
  body: unknown;
  bytes: number;
  ttl: number;
  urgency: string;
  topic: string;
};

/** A push sender that reaches nobody: it keeps what it was given and answers as a test says. */
export function fakeSender(
  answer: (to: Subscription, nth: number) => SendAnswer | number = () => 201,
): PushSender & { readonly sent: Sent[]; readonly most: () => number } {
  const sent: Sent[] = [];
  let [open, most] = [0, 0];
  return {
    sent,
    most: () => most,
    send: async (to, body, o) => {
      open += 1;
      most = Math.max(most, open);
      const text = new TextDecoder().decode(body);
      sent.push({ to, body: JSON.parse(text) as unknown, bytes: body.byteLength, ...o });
      const given = answer(to, sent.length);
      await Promise.resolve();
      open -= 1;
      return typeof given === 'number' ? { status: given, retryAfter: null } : given;
    },
  };
}

/** Joins bytes. */
const bytesOf = (...parts: (Uint8Array | string | number)[]): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    parts.flatMap((part) => {
      if (typeof part === 'number') return [part];
      return [...(typeof part === 'string' ? new TextEncoder().encode(part) : part)];
    }),
  );

/** HKDF with SHA-256, in one step. */
async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  input: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey('raw', input, 'HKDF', false, ['deriveBits']);
  const params = { name: 'HKDF', hash: 'SHA-256', salt, info };
  return new Uint8Array(await crypto.subtle.deriveBits(params, key, bytes * 8));
}

/** Opens a message as the browser that holds the keys of the example does (RFC 8291, RFC 8188). */
export async function openMessage(message: Uint8Array): Promise<Uint8Array> {
  const salt = bytesOf(message.subarray(0, 16));
  const keyLength = message[20] ?? 0;
  const theirs = bytesOf(message.subarray(21, 21 + keyLength));
  const sealed = bytesOf(message.subarray(21 + keyLength));
  const mine = fromB64url(RFC.p256dh);
  const part = (from: number): string =>
    btoa(String.fromCharCode(...mine.subarray(from, from + 32)))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace('=', '');
  const curve = { name: 'ECDH', namedCurve: 'P-256' };
  const jwk = { kty: 'EC', crv: 'P-256', x: part(1), y: part(33), d: RFC.privateKey };
  const own = await crypto.subtle.importKey('jwk', jwk, curve, false, ['deriveBits']);
  const other = await crypto.subtle.importKey('raw', theirs, curve, false, []);
  const ecdh = { name: 'ECDH', public: other } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const shared = new Uint8Array(await crypto.subtle.deriveBits(ecdh, own, 256));
  const input = await hkdf(
    fromB64url(RFC.auth),
    shared,
    bytesOf('WebPush: info\0', mine, theirs),
    32,
  );
  const key = await hkdf(salt, input, bytesOf('Content-Encoding: aes128gcm\0'), 16);
  const iv = await hkdf(salt, input, bytesOf('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  const open = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aes, sealed));
  // The last record ends with a 2 and any number of zeros.
  return open.subarray(0, open.lastIndexOf(2));
}
