import type { Clock } from '@pitchkin/engine';

/** The phone's clock, which may be wrong: the server never trusts it. */
export const systemClock: Clock = { now: () => Date.now() };
