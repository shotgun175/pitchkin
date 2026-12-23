import type { JobDef } from './types';

/** How each job is done, by its kind; a sweep by its id, since all sweeps have one kind. */
export const JOBS: ReadonlyMap<string, JobDef> = new Map<string, JobDef>();
