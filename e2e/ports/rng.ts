import { randomFillSync } from 'node:crypto';
import type { Rng } from '@pitchkin/engine';

/** Randomness, for the ids, links and logins of what a test makes. Nothing else in e2e/ draws any. */
export const rng: Rng = { fill: (bytes) => randomFillSync(bytes) };
