import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../dev-account.mjs';

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

let db = new DatabaseSync(':memory:');
let lines: string[] = [];
let sent: Sent[] = [];
let targets: string[] = [];
/** What the servers answer instead, by the end of the address. */
let instead: Record<string, Response> = {};

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync('packages/db/migrations/ledger/0001_ledger.sql', 'utf8'));
  db.exec("INSERT INTO meta (key, value) VALUES ('environment', 'dev')");
  [lines, sent, targets, instead] = [[], [], [], {}];
});
afterEach(() => db.close());

/** Answers as the emulator and the Worker do. */
function send(url: string, init: RequestInit): Promise<Response> {
  const body = JSON.parse(String(init.body)) as Record<string, unknown>;
  sent.push({ url, headers: init.headers as Record<string, string>, body });
  const [end, answer] = Object.entries(instead).find(([each]) => url.includes(each)) ?? [];
  if (end !== undefined && answer !== undefined) return Promise.resolve(answer);
  const tokens = { idToken: `token-${sent.length}`, localId: 'login-1' };
  const codes = Array.from({ length: 10 }, (_, i) => `CODE-${i}`);
  return Promise.resolve(Response.json(url.includes('/api/') ? { codes } : tokens));
}
/** Runs SQL as wrangler does: every statement in turn, and the rows of each. */
function execute(target: string, _database: string, file: string): Promise<unknown> {
  targets.push(target);
  const results = readFileSync(file, 'utf8')
    .split(';')
    .filter((each) => each.trim() !== '')
    .map((each) => ({ results: db.prepare(each).all() }));
  return Promise.resolve(results);
}
const start = (...args: string[]): Promise<number> =>
  main(args, { send, execute, print: (line: string) => void lines.push(line) });

describe('an account for trying things out', () => {
  it('has a verified login of the emulator and an invite of its own', async () => {
    expect(await start()).toBe(0);
    const [made, verified, signedIn, signup] = sent;
    expect(made?.url).toMatch(/^http:\/\/127\.0\.0\.1:9099\/.*accounts:signUp\?key=/);
    expect(verified?.body).toEqual({ localId: 'login-1', emailVerified: true });
    // The first token still says that the address is not verified.
    expect(signedIn?.url).toContain('accounts:signInWithPassword');
    expect(signup?.url).toBe('http://localhost:8787/api/auth/signup');
    expect(signup?.headers).toMatchObject({ Origin: 'http://localhost:5173' });
    expect(signup?.body).toMatchObject({ idToken: 'token-3', displayName: 'Robin', locale: 'en' });
    const { id, secret } = signup?.body['invite'] as { id: string; secret: string };
    const row = db.prepare('SELECT * FROM invites').get();
    expect(row).toMatchObject({ id, used_at: null, group_id: null, seat_id: null });
    expect(Buffer.from(row?.['secret_hash'] as Uint8Array)).toEqual(
      createHash('sha256').update(secret).digest(),
    );
    expect(Number(row?.['expires_at'])).toBeGreaterThan(Number(row?.['created_at']));
    expect(new Set(targets)).toEqual(new Set(['local']));
  });

  it('shows the login and the codes, which nothing else keeps', async () => {
    await start();
    const { email, password } = sent[0]?.body as { email: string; password: string };
    expect(email).toMatch(/^robin-[a-f0-9]{8}@example\.com$/);
    const text = lines.join('\n');
    for (const each of [email, password, 'CODE-0', 'CODE-9']) expect(text).toContain(each);
    expect(text).not.toContain('token-');
  });

  it('is another one each time', async () => {
    await start();
    await start();
    expect(new Set(sent.map(({ body }) => body['email']).filter(Boolean)).size).toBe(2);
    expect(db.prepare('SELECT count(*) AS n FROM invites').get()).toEqual({ n: 2 });
  });

  it('is not made on a database that is not the one of this computer', async () => {
    db.exec("UPDATE meta SET value = 'prod'");
    expect(await start()).toBe(1);
    expect(sent).toEqual([]);
    expect(db.prepare('SELECT count(*) AS n FROM invites').get()).toEqual({ n: 0 });
    expect(lines).toEqual(['The local database is not ready. Run: npm run db:local']);
  });

  it('says which server did not do its part', async () => {
    instead = { 'accounts:signUp': new Response('{}', { status: 400 }) };
    expect(await start()).toBe(1);
    expect(lines).toEqual(['The sign-in emulator answered 400.']);
    [lines, instead] = [
      [],
      { '/api/': Response.json({ code: 'invite_invalid' }, { status: 404 }) },
    ];
    expect(await start()).toBe(1);
    expect(lines).toEqual(['The Worker answered 404 (invite_invalid).']);
    lines = [];
    const down = (): Promise<Response> => Promise.reject(new TypeError('fetch failed'));
    expect(await main([], { send: down, execute, print: (line) => void lines.push(line) })).toBe(1);
    expect(lines).toEqual([
      'The sign-in emulator does not answer. Run npm run dev in another terminal first.',
    ]);
  });

  it('takes no argument', async () => {
    expect(await start('--env', 'staging')).toBe(2);
    expect([sent, targets]).toEqual([[], []]);
  });
});
