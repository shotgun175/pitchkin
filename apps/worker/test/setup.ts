import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

// Every test file starts from migrated, empty databases and the rows that pin a ledger to its
// environment and a receipt database to its slot. Storage is isolated per test file, so no file sees
// another file's rows.
await applyD1Migrations(env.LEDGER, env.LEDGER_MIGRATIONS);
for (const [index, receipts] of [env.RECEIPTS_1, env.RECEIPTS_2].entries()) {
  await applyD1Migrations(receipts, env.RECEIPTS_MIGRATIONS);
  await receipts
    .prepare("INSERT OR IGNORE INTO slot_meta (environment, slot) VALUES ('dev', ?1)")
    .bind(index + 1)
    .run();
}

await env.LEDGER.prepare(
  'INSERT INTO meta (key, value) SELECT key, value FROM json_each(?1) WHERE true ON CONFLICT (key) DO NOTHING',
)
  .bind(
    JSON.stringify({
      environment: 'dev',
      firebase_issuer: 'https://securetoken.google.com/demo-pitchkin',
      app_origin: 'http://localhost:5173',
    }),
  )
  .run();
