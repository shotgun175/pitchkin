// The modules that catalog-plugin.ts makes. This file has no import of its own, or it would not be global.

/** The texts of one language by key. */
declare module 'virtual:catalog/*' {
  const catalog: Record<string, import('./format.ts').Compiled>;
  export default catalog;
}

/** The texts of the notices, by language and key, for the service worker, which cannot load a file later. */
declare module 'virtual:catalog/push' {
  const catalogs: Record<string, Record<string, import('./format.ts').Compiled>>;
  export default catalogs;
}

/** The words that stand for a time, by language and key. */
declare module 'virtual:catalog/time' {
  const catalogs: Record<string, Record<string, import('./format.ts').Compiled>>;
  export default catalogs;
}
