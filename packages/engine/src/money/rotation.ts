import { EngineError } from '../errors';

/** A UUID in canonical lower-case form: 8-4-4-4-12 hexadecimal digits. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Returns the 16 bytes of a canonical lower-case UUID; anything else breaks the contract. */
export function uuidBytes(id: string): Uint8Array {
  if (!UUID.test(id)) throw new EngineError('bad_id');
  const hex = id.replaceAll('-', '');
  const bytes = new Uint8Array(16);
  for (let index = 0; index < 16; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

/** FNV-1a, 32 bits: offset basis 0x811c9dc5, prime 0x01000193 (spec 7.7, T7). */
export function fnv1a32(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Where the tie-break rotation starts among n seats sorted by id: FNV-1a of the entity id's 16 bytes, mod n. */
export function rotationStart(entityId: string, n: number): number {
  if (!Number.isSafeInteger(n) || n < 1) throw new EngineError('no_seats');
  return fnv1a32(uuidBytes(entityId)) % n;
}
