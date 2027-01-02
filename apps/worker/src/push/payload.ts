import type { PushPayload } from '@pitchkin/engine';
import { InternalError } from '../write/internal';

/** The bytes of every message before it is sealed, so that its length tells nothing. */
const PAYLOAD_BYTES = 512;

/**
 * Writes a message as JSON with spaces up to the one length that all of them have.
 *
 * @throws {InternalError} payload_too_large when the JSON alone is longer.
 */
export function padPayload(payload: PushPayload): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(payload));
  if (json.byteLength > PAYLOAD_BYTES) throw new InternalError('payload_too_large');
  const padded = new Uint8Array(PAYLOAD_BYTES).fill(0x20);
  padded.set(json);
  return padded;
}
