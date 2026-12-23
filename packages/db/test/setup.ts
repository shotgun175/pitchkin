import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

// Every test file starts from an empty ledger with every migration applied (spec 12.4). Storage is
// isolated per test file, so no file sees another file's rows.
await applyD1Migrations(env.LEDGER, env.LEDGER_MIGRATIONS);
