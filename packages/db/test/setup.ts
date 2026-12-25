import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

// Every test file starts from an empty ledger and an empty receipt database, each with every migration
// applied (spec 12.4). Storage is isolated per test file, so no file sees another file's rows.
await applyD1Migrations(env.LEDGER, env.LEDGER_MIGRATIONS);
await applyD1Migrations(env.RECEIPTS, env.RECEIPTS_MIGRATIONS);
