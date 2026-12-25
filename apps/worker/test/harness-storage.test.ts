import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';

/** Reads one value of the ledger's meta table. */
async function meta(key: string): Promise<unknown> {
  return env.LEDGER.prepare('SELECT value FROM meta WHERE key = ?1').bind(key).first('value');
}

it('sees no storage of another test file, whichever runs first', async () => {
  expect(await meta('probe:harness')).toBeNull();
  await env.LEDGER.prepare("INSERT INTO meta (key, value) VALUES ('probe:storage', 'x')").run();
  expect(await meta('probe:storage')).toBe('x');
});
