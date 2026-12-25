import { InternalError } from '../write/internal';

/** Writes bytes as base64 with padding. Native code does it: a chunk of a photo is half a megabyte. */
export function encodeBase64(bytes: Uint8Array): string {
  return bytes.toBase64();
}

/**
 * Reads base64.
 *
 * @throws {InternalError} When the text is not base64: what was stored is damaged.
 */
export function decodeBase64(text: string): Uint8Array {
  try {
    return Uint8Array.fromBase64(text);
  } catch {
    throw new InternalError('base64');
  }
}
