import type { Clock } from '@pitchkin/engine';

/** The wall clock, for the ids and times of what a test makes. Nothing else in e2e/ reads the time. */
export const clock: Clock = { now: () => Date.now() };
