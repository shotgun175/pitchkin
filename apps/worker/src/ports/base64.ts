/** Writes bytes as base64 with padding. Native code does it: a chunk of a photo is half a megabyte. */
export function encodeBase64(bytes: Uint8Array): string {
  return bytes.toBase64();
}

/**
 * Reads base64.
 *
 * @throws {SyntaxError} When the text is not base64.
 */
export function decodeBase64(text: string): Uint8Array {
  return Uint8Array.fromBase64(text);
}
