import type { D1Migration } from 'cloudflare:test';

// The bindings of the test environment. The generated type covers every environment at once, so it
// says that a binding only some have may be missing; here all of these are there.
declare global {
  interface ImportMeta {
    /** The text of source files, which vite puts in the place of this call. */
    glob(
      pattern: string,
      options: { query: '?raw'; import: 'default'; eager: true },
    ): Record<string, string>;
  }
  namespace Cloudflare {
    interface Env {
      readonly RECEIPTS_2: D1Database;
      /** The ledger migrations, applied by setup.ts. */
      readonly LEDGER_MIGRATIONS: D1Migration[];
      /** The receipt migrations, applied to both receipt databases; empty until there are any. */
      readonly RECEIPTS_MIGRATIONS: D1Migration[];
      /** The secrets vitest.config.ts makes on every start, and the public half of the VAPID pair. */
      readonly SERVER_KEY: string;
      readonly VAPID_PRIVATE_KEY: string;
      readonly VAPID_PUBLIC_KEY: string;
    }
  }
}

export {};
