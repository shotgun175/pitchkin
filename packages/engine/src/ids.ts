import { v5, v7 } from 'uuid';
import type { Clock, Rng } from './ports';

/** Lower-case Crockford base32, the alphabet of seat and item-line ids (spec 7.1). */
const SHORT_ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** A new UUIDv7 for a group, entity, op or file, from the Clock and Rng ports (spec 7.1, 12.1). */
export function newEntityId(clock: Clock, rng: Rng): string {
  return v7({ msecs: clock.now(), random: rng.fill(new Uint8Array(16)) });
}

/**
 * A UUIDv5 derived from a parent id and a name (spec 7.1): the children of squaring up with a
 * friend everywhere, recurring posts, import rows and bundle steps. The same inputs always give
 * the same id, so a replay finds what it made before. Call it with validated input: a parent
 * that is not a UUID throws.
 */
export function deriveId(parent: string, name: string): string {
  return v5(name, parent);
}

/** A new seat or item-line id: 10 base32 characters, 50 random bits (spec 7.1). */
export function newShortId(rng: Rng): string {
  let id = '';
  for (const byte of rng.fill(new Uint8Array(10))) id += SHORT_ID_ALPHABET.charAt(byte & 31);
  return id;
}
