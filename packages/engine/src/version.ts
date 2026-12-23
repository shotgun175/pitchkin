/** The rounding and money rules' version, written as eng in every money state (spec 7.7). */
export const ENGINE_VERSION = 1;

/** Every engine version whose states this engine computes; an old state keeps its result forever. */
export const ENGINE_VERSIONS = [1] as const;

/** The op payload version, written as ops.schema_v; upcasters lift older ones (spec 7.11). */
export const SCHEMA_VERSION = 1;
