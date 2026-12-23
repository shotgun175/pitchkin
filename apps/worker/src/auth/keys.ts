import { fromB64url } from '../ports/b64';

/** The length of the server key and of every key made from it, in bytes. */
const KEY_BYTES = 32;

/**
 * Makes the key of one purpose from the server key, so that a value made for one use can never pass for
 * another.
 *
 * @throws {RangeError} When the server key is not 32 bytes.
 * @throws {TypeError} When the server key is not base64url.
 */
export async function serverSubkey(
  serverKey: string,
  purpose: 'challenge' | 'email' | 'topic',
): Promise<Uint8Array<ArrayBuffer>> {
  const secret = fromB64url(serverKey);
  if (secret.byteLength !== KEY_BYTES) throw new RangeError('the server key is not 32 bytes');
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const params = {
    name: 'HKDF',
    hash: 'SHA-256',
    salt: new Uint8Array(0),
    info: new TextEncoder().encode(`pitchkin:v1:${purpose}`),
  };
  return new Uint8Array(await crypto.subtle.deriveBits(params, key, KEY_BYTES * 8));
}

/** The SHA-256 of bytes, or of a text as UTF-8. */
export async function sha256(data: string | Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

/** Says whether bytes are the same, in a time that does not tell where they differ. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

/** The HMAC-SHA-256 of a text, which nobody can repeat without the key. */
export async function hmacSha256(
  key: Uint8Array<ArrayBuffer>,
  text: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const algorithm = { name: 'HMAC', hash: 'SHA-256' };
  const hmac = await crypto.subtle.importKey('raw', key, algorithm, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode(text)));
}
