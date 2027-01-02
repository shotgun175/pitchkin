import type { Rng } from '@pitchkin/engine';

/** The one part of the browser's crypto this file uses; the sync folder compiles without the DOM's types. */
declare const crypto: { getRandomValues(bytes: Uint8Array): Uint8Array };

/** Random bytes fit for ids and link secrets. */
export const systemRng: Rng = { fill: (bytes) => crypto.getRandomValues(bytes) };
