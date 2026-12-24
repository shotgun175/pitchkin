import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { CountingDb } from '../src/db/counting';
import { receiptStores } from '../src/ports/blob-store';
import { ledger } from './helpers/db';
import { blockedFetches } from './net-guard';

/** Reads one value of the ledger's meta table. */
async function meta(key: string): Promise<unknown> {
  return env.LEDGER.prepare('SELECT value FROM meta WHERE key = ?1').bind(key).first('value');
}

describe('the Worker test harness', () => {
  it('runs in workerd', () => {
    expect(navigator.userAgent).toBe('Cloudflare-Workers');
  });

  it('starts from the migrated ledger, pinned to the local environment', async () => {
    // Each migration raises it by one, so this holds on the migrations of a later version too.
    expect(await meta('schema_version')).toBe(String(env.LEDGER_MIGRATIONS.length));
    expect(await meta('environment')).toBe('dev');
    expect(await meta('firebase_issuer')).toBe('https://securetoken.google.com/demo-pitchkin');
    expect(await meta('app_origin')).toBe('http://localhost:5173');
  });

  it('starts with receipt databases that the Worker takes for those of their slots', async () => {
    const stores = receiptStores(env as unknown as Env, new CountingDb(ledger()));
    for (const slot of [1, 2]) expect(await stores(slot)?.get('group', 'file', 0, 1)).toBeNull();
  });

  it('gives the bindings of the test environment and fresh keys', async () => {
    expect(env.ENVIRONMENT).toBe('dev');
    expect(env.FIREBASE_PROJECT_ID).toBe('demo-pitchkin');
    expect('AI' in env).toBe(false);
    expect('ANON_LIMIT' in env).toBe(false);
    for (const receipts of [env.RECEIPTS_1, env.RECEIPTS_2])
      expect(await receipts.prepare('SELECT 1 AS one').first('one')).toBe(1);
    expect(env.SERVER_KEY).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { x, y } = JSON.parse(env.VAPID_PRIVATE_KEY) as { x: string; y: string };
    const point = Uint8Array.fromBase64(env.VAPID_PUBLIC_KEY, { alphabet: 'base64url' });
    expect([point.length, point[0]]).toEqual([65, 4]);
    const part = (from: number): string =>
      point.slice(from, from + 32).toBase64({ alphabet: 'base64url', omitPadding: true });
    expect([part(1), part(33)]).toEqual([x, y]);
  });

  it('blocks and records every outbound request', async () => {
    await expect(fetch('https://example.com/a?b=c')).rejects.toThrow('network blocked');
    await expect(fetch(new URL('https://example.org/'))).rejects.toThrow('network blocked');
    await expect(fetch(new Request('https://example.net/'))).rejects.toThrow('network blocked');
    // Reading the list empties it, so the check after each test passes for a request asked for here.
    expect(blockedFetches()).toEqual(['example.com', 'example.org', 'example.net']);
    expect(blockedFetches()).toEqual([]);
  });

  it('sees no storage of another test file', async () => {
    // harness-storage.test.ts does the same with the two names swapped.
    expect(await meta('probe:storage')).toBeNull();
    await env.LEDGER.prepare("INSERT INTO meta (key, value) VALUES ('probe:harness', 'x')").run();
    expect(await meta('probe:harness')).toBe('x');
  });
});
