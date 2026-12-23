/** The Clock port (spec 12.1): engine callers read the time only through it. Adapters live in the apps. */
export type Clock = { readonly now: () => number };

/** The Rng port (spec 12.1): fills a buffer with random bytes and returns it. Adapters live in the apps. */
export type Rng = { readonly fill: (bytes: Uint8Array) => Uint8Array };
