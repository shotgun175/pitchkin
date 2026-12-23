import type { Rng } from '@pitchkin/engine';

/** Random bytes fit for secrets. */
export const systemRng: Rng = { fill: (bytes) => crypto.getRandomValues(bytes) };
