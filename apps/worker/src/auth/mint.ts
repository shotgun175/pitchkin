import type { Rng } from '@pitchkin/engine';
import { toB64url } from '../ports/b64';
import { sha256 } from './keys';

/** A new secret for the cookie, and its hash for the database. */
export type NewSecret = { secret: string; hash: Uint8Array };

/** Random bytes as text. */
const random = (rng: Rng, bytes: number): string => toB64url(rng.fill(new Uint8Array(bytes)));

/** Makes a session secret of 256 bits. Only its hash is ever stored. */
export async function newSecret(rng: Rng): Promise<NewSecret> {
  const secret = random(rng, 32);
  return { secret, hash: await sha256(secret) };
}

/** Makes the id, of 128 bits, and the secret of a new device. */
export async function newDevice(rng: Rng): Promise<{ id: string } & NewSecret> {
  return { id: random(rng, 16), ...(await newSecret(rng)) };
}
