/** Writes bytes as base64url without padding. */
export function toB64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/**
 * Reads base64url without padding.
 *
 * @throws {TypeError} When the text is not exactly what toB64url writes for some bytes, so that no two
 *   texts stand for the same bytes.
 */
export function fromB64url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[\w-]*$/.test(text) || text.length % 4 === 1) throw new TypeError('not base64url');
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  if (toB64url(bytes) !== text) throw new TypeError('not base64url');
  return bytes;
}
