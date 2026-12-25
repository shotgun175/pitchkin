import type { Clock } from '@pitchkin/engine';

/** The wall clock. In a Worker it stands still while code computes and moves on with each call out. */
export const systemClock: Clock = { now: () => Date.now() };
