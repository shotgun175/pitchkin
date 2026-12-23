import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Target } from '../lib/wrangler.mjs';
import { main } from '../owner-invite.mjs';

const ORIGIN = 'http://localhost:5173';
const SECRET = Buffer.from(Array.from({ length: 32 }, (_, i) => 255 - i));

let db = new DatabaseSync(':memory:');
/** What the script gave to wrangler, and the files it came in. */
let ran: { target: D1Target; database: string; file: string; text: string }[] = [];
let lines: string[] = [];

/** Sets a meta row. */
const put = (key: string, value: string): void => {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(key, value);
};
const meta = (key: string): unknown =>
  db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.['value'];

/** The clock of the database, in milliseconds. */
const dbNow = (): number => 1_000 * Number(db.prepare('SELECT unixepoch() AS now').get()?.['now']);

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (key TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL)');
  put('environment', 'dev');
  put('app_origin', ORIGIN);
  [ran, lines] = [[], []];
});
afterEach(() => db.close());

/** Runs SQL as wrangler does: every statement in turn, and the rows of each. */
function execute(target: D1Target, database: string, file: string): Promise<unknown> {
  const text = readFileSync(file, 'utf8');
  ran.push({ target, database, file, text });
  const results = text
    .split(';')
    .filter((each) => each.trim() !== '')
    .map((each) => ({ results: db.prepare(each).all(), success: true }));
  return Promise.resolve(results);
}

/** Runs the script. */
const start = (args: string[], parts: object = {}): Promise<number> =>
  main(args, {
    execute,
    print: (line: string) => void lines.push(line),
    random: () => SECRET,
    terminal: true,
    ...parts,
  });

const secret = SECRET.toString('base64url');
const hash = createHash('sha256').update(secret).digest('base64url');

describe('the invite of the owner', () => {
  it('stores the hash of the secret and shows the link once', async () => {
    expect(await start(['--env', 'local'])).toBe(0);
    expect(secret).toHaveLength(43);
    expect(meta('owner_invite_hash')).toBe(hash);
    const link = `${ORIGIN}/i/owner#${secret}`;
    expect(lines.filter((line) => line.includes(secret))).toEqual([link]);
    expect(ran.every(({ text }) => !text.includes(secret))).toBe(true);
    expect(new Set(ran.map(({ target, database }) => `${target} ${database}`))).toEqual(
      new Set(['local pitchkin-ledger']),
    );
    // Its files are gone.
    expect(ran.some(({ file }) => existsSync(file))).toBe(false);
  });

  it('ends an hour later, by the clock of the database, and says so', async () => {
    const before = dbNow();
    expect(await start(['--env', 'local'])).toBe(0);
    const until = meta('owner_invite_until');
    expect(until).toMatch(/^\d{13}$/);
    expect(Number(until)).toBeGreaterThanOrEqual(before + 3_600_000);
    expect(Number(until)).toBeLessThanOrEqual(dbNow() + 3_600_000);
    expect(lines[0]).toContain('for one hour');
  });

  it('takes the place of a link that was never used, and starts the hour again', async () => {
    put('owner_invite_hash', 'old');
    put('owner_invite_until', '1');
    expect(await start(['--env', 'local'])).toBe(0);
    expect(meta('owner_invite_hash')).toBe(hash);
    expect(Number(meta('owner_invite_until'))).toBeGreaterThan(dbNow());
  });

  it('is refused once the owner exists', async () => {
    put('owner_setup_done', '0199f2a0-0000-7000-8000-000000000001');
    put('owner_invite_hash', 'old');
    expect(await start(['--env', 'local'])).toBe(1);
    expect(lines).toEqual(['The owner account already exists.']);
    expect(meta('owner_invite_hash')).toBe('old');
  });

  it('shows no link when the owner came to be in between', async () => {
    let calls = 0;
    const late = (target: D1Target, database: string, file: string): Promise<unknown> => {
      calls += 1;
      if (calls === 2) put('owner_setup_done', 'x');
      return execute(target, database, file);
    };
    expect(await start(['--env', 'local'], { execute: late })).toBe(1);
    expect(lines).toEqual(['The owner account already exists.']);
    expect(meta('owner_invite_hash')).toBeUndefined();
    expect(meta('owner_invite_until')).toBeUndefined();
  });

  it('is made in a terminal only, where nothing keeps the link', async () => {
    expect(await start(['--env', 'local'], { terminal: false })).toBe(1);
    expect(ran).toEqual([]);
    expect(lines.join()).not.toContain(secret);
  });

  it.each([
    [[]],
    [['--env']],
    [['--env', 'e2e']],
    [['--env', 'prod']],
    [['local']],
    [['--env', 'local', 'x']],
  ])('explains itself for %j', async (args) => {
    expect(await start(args)).toBe(2);
    expect(lines.join('\n')).toContain('--env <local|staging|production>');
    expect(ran).toEqual([]);
  });

  it.each([
    ['another environment', 'environment', 'prod'],
    ['an origin that is no origin', 'app_origin', "https://x.example/';--"],
    ['an origin without https', 'app_origin', 'http://app.example.com'],
  ])('stops on a ledger of %s', async (_, key, value) => {
    db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(value, key);
    expect(await start(['--env', 'local'])).toBe(1);
    expect(meta('owner_invite_hash')).toBeUndefined();
    expect(lines.join()).not.toContain(secret);
    expect(lines.join()).not.toContain(value);
  });

  it('stops when wrangler fails, or answers something else', async () => {
    const fails = vi.fn(() => Promise.reject(new Error('wrangler d1 execute failed')));
    expect(await start(['--env', 'local'], { execute: fails })).toBe(1);
    expect(lines).toEqual(['wrangler d1 execute failed']);
    for (const answer of [null, [], [{ results: [{ 'Rows read': 4 }] }], [{}]]) {
      lines = [];
      expect(await start(['--env', 'local'], { execute: () => Promise.resolve(answer) })).toBe(1);
      expect(lines.join()).not.toContain(secret);
    }
  });
});
