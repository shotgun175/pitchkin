import fc from 'fast-check';
import { inject } from 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    /** The runtime a project runs in (spec 12.2). */
    runtime: 'node' | 'workerd' | 'webkit';
    /** Runs per property: 1,000 in engine-node and 100 elsewhere at pull request depth (spec 12.2). */
    fcRuns: number;
    /** The fast-check seed: fixed at pull request depth, fresh and printed in the nightly (spec 12.2, L8). */
    fcSeed: number;
    /** How many stories the simulator of the sync tells in all, and with how many phones at most. */
    simRuns: number;
    simPhones: number;
    /** The seed of the stories that are new in each run. A failure prints it. */
    simSeed: number;
    /** 1 has the Worker also play the two whole days of its cost model. */
    costFull: number;
  }
}

/** Runs a property with this project's run count and seed; a failure prints the seed and the path to replay. */
export function checkProperty<Ts>(property: fc.IProperty<Ts>): void {
  fc.assert(property, { numRuns: inject('fcRuns'), seed: inject('fcSeed') });
}

/** The runtime this project says it runs in. */
export function projectRuntime(): 'node' | 'workerd' | 'webkit' {
  return inject('runtime');
}
