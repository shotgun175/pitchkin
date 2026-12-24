import type { D1Migration } from 'cloudflare:test';

declare global {
  namespace Cloudflare {
    interface Env {
      /** The ledger database the db project tests against: local D1 inside workerd (spec 12.4). */
      readonly LEDGER: D1Database;
      /** The ledger migrations, read in vitest.config.ts by readD1Migrations and applied by setup.ts. */
      readonly LEDGER_MIGRATIONS: D1Migration[];
      /** A receipt database, and its migrations, treated the same way. */
      readonly RECEIPTS: D1Database;
      readonly RECEIPTS_MIGRATIONS: D1Migration[];
      /** The committed packages/db/schema.snapshot.sql, read in vitest.config.ts; empty until npm run db:snapshot writes it. */
      readonly SCHEMA_SNAPSHOT: string;
    }
  }
}

export {};
