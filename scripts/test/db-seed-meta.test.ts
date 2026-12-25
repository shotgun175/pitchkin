import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main as seed } from '../db-seed-meta.mjs';
import { main as dbLocal } from '../db-local.mjs';
import type { D1Target } from '../lib/wrangler.mjs';
import { makeTempRepo } from './helpers/temp-repo';

const LEDGER = readFileSync('packages/db/migrations/ledger/0001_ledger.sql', 'utf8');
const SLOT_META =
  'CREATE TABLE slot_meta (environment TEXT NOT NULL, slot INTEGER NOT NULL, PRIMARY KEY (slot))';

let databases = new Map<string, DatabaseSync>();
let ran: { target: D1Target; database: string; persistTo: string | undefined }[] = [];
let lines: string[] = [];
const print = (line: string): void => void lines.push(line);
const db = (name: string): DatabaseSync => databases.get(name) as DatabaseSync;
const rows = (name: string, sql: string): unknown[] =>
  db(name)
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

beforeEach(() => {
  databases = new Map(
    ['pitchkin-ledger', 'pitchkin-receipts-1', 'pitchkin-receipts-2'].map((name) => [
      name,
      new DatabaseSync(':memory:'),
    ]),
  );
  db('pitchkin-ledger').exec(LEDGER);
  for (const name of ['pitchkin-receipts-1', 'pitchkin-receipts-2']) db(name).exec(SLOT_META);
  [ran, lines] = [[], []];
});
afterEach(() => {
  for (const each of databases.values()) each.close();
});

/** Runs SQL as wrangler does: every statement in turn, and the rows of each. */
function execute(
  target: D1Target,
  database: string,
  file: string,
  { persistTo }: { persistTo?: string } = {},
): Promise<unknown> {
  ran.push({ target, database, persistTo });
  const results = readFileSync(file, 'utf8')
    .split(';')
    .filter((each) => each.trim() !== '')
    .map((each) => ({ results: db(database).prepare(each).all(), success: true }));
  return Promise.resolve(results);
}
const start = (...args: string[]): Promise<number> => seed(args, { execute, print });

const META =
  "SELECT key, value FROM meta WHERE key IN ('environment', 'firebase_issuer', 'app_origin') ORDER BY key";
const SLOTS =
  'SELECT slot, binding, status, bytes_used, file_count FROM receipt_slots ORDER BY slot';

describe('marking databases as those of an environment', () => {
  it.each<[string, D1Target, string, string, string]>([
    ['dev', 'local', 'dev', 'demo-pitchkin', 'http://localhost:5173'],
    ['e2e', 'e2e', 'dev', 'demo-pitchkin', 'http://localhost:5173'],
    [
      'staging',
      'staging',
      'staging',
      'pitchkin-staging',
      'https://app.pitchkin-staging.workers.dev',
    ],
    ['production', 'production', 'prod', 'pitchkin-b49c1', 'https://app.pitchkin.workers.dev'],
  ])('writes what the settings of %s say', async (env, target, environment, project, origin) => {
    expect(await start('--env', env, '--slots', '1')).toBe(0);
    expect(rows('pitchkin-ledger', META)).toEqual([
      { key: 'app_origin', value: origin },
      { key: 'environment', value: environment },
      { key: 'firebase_issuer', value: `https://securetoken.google.com/${project}` },
    ]);
    expect(rows('pitchkin-receipts-1', 'SELECT * FROM slot_meta')).toEqual([
      { environment, slot: 1 },
    ]);
    expect(new Set(ran.map((each) => each.target))).toEqual(new Set([target]));
  });

  it('makes the first slot the active one and the rest standby', async () => {
    expect(await start('--slots', '1,2')).toBe(0);
    const empty = { bytes_used: 0, file_count: 0 };
    expect(rows('pitchkin-ledger', SLOTS)).toEqual([
      { slot: 1, binding: 'RECEIPTS_1', status: 'active', ...empty },
      { slot: 2, binding: 'RECEIPTS_2', status: 'standby', ...empty },
    ]);
    expect(rows('pitchkin-receipts-2', 'SELECT * FROM slot_meta')).toEqual([
      { environment: 'dev', slot: 2 },
    ]);
    const [{ created_at: at }] = rows(
      'pitchkin-ledger',
      'SELECT created_at FROM receipt_slots',
    ) as [{ created_at: number }];
    expect(at).toBeGreaterThan(1_700_000_000_000);
  });

  it('changes nothing the second time, not even a slot that is full by now', async () => {
    await start('--slots', '1');
    db('pitchkin-ledger').exec("UPDATE receipt_slots SET status = 'full', bytes_used = 7");
    expect(await start('--slots', '1,2')).toBe(0);
    expect(rows('pitchkin-ledger', SLOTS)).toMatchObject([
      { slot: 1, status: 'full', bytes_used: 7 },
      { slot: 2, status: 'standby' },
    ]);
    expect(rows('pitchkin-receipts-1', 'SELECT * FROM slot_meta')).toHaveLength(1);
  });

  it('leaves the slots alone when none is named', async () => {
    expect(await start()).toBe(0);
    expect(rows('pitchkin-ledger', SLOTS)).toEqual([]);
    expect(ran.map((each) => each.database)).toEqual(['pitchkin-ledger']);
  });

  it('refuses a ledger of another environment, and writes nothing to it', async () => {
    db('pitchkin-ledger').exec("INSERT INTO meta (key, value) VALUES ('environment', 'prod')");
    const before = rows('pitchkin-ledger', 'SELECT * FROM meta ORDER BY key');
    expect(await start('--env', 'staging', '--slots', '1')).toBe(1);
    expect(lines).toEqual(['This database belongs to prod.']);
    expect(rows('pitchkin-ledger', 'SELECT * FROM meta ORDER BY key')).toEqual(before);
    expect(rows('pitchkin-receipts-1', 'SELECT * FROM slot_meta')).toEqual([]);
    expect(rows('pitchkin-ledger', SLOTS)).toEqual([]);
  });

  it.each(['firebase_issuer', 'app_origin'])('refuses a ledger with another %s', async (key) => {
    await start();
    db('pitchkin-ledger').prepare("UPDATE meta SET value = 'x' WHERE key = ?").run(key);
    lines = [];
    expect(await start('--slots', '1')).toBe(1);
    expect(lines).toEqual([
      `This database belongs to dev, but its ${key} is not the one in wrangler.jsonc.`,
    ]);
    expect(rows('pitchkin-receipts-1', 'SELECT * FROM slot_meta')).toEqual([]);
  });

  it.each([
    ['of another environment', "('prod', 1)", 'This database belongs to prod.'],
    ['of another slot', "('dev', 2)", 'The database of slot 1 says that it is another slot.'],
    [
      'with two rows',
      "('dev', 1), ('dev', 2)",
      'The database of slot 1 says that it is another slot.',
    ],
  ])('refuses a receipt database %s, and adds no slot', async (_, values, line) => {
    db('pitchkin-receipts-1').exec(`INSERT INTO slot_meta (environment, slot) VALUES ${values}`);
    const before = rows('pitchkin-receipts-1', 'SELECT * FROM slot_meta');
    expect(await start('--slots', '1')).toBe(1);
    expect(lines).toEqual([line]);
    expect(rows('pitchkin-receipts-1', 'SELECT * FROM slot_meta')).toEqual(before);
    expect(rows('pitchkin-ledger', SLOTS)).toEqual([]);
  });

  it('says so when a slot of the ledger is another one', async () => {
    db('pitchkin-ledger').exec(
      "INSERT INTO receipt_slots (slot, binding, status, created_at) VALUES (2, 'RECEIPTS_9', 'active', 1)",
    );
    expect(await start('--slots', '1,2')).toBe(1);
    expect(lines).toEqual(['The ledger has another database for slot 2.']);
  });

  it.each(['firebase_issuer', 'app_origin'])(
    'writes nothing into a ledger without an environment that has another %s',
    async (key) => {
      db('pitchkin-ledger').prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run(key, 'x');
      const before = rows('pitchkin-ledger', 'SELECT * FROM meta ORDER BY key');
      expect(await start()).toBe(1);
      expect(lines).toEqual(['This database belongs to another environment.']);
      expect(rows('pitchkin-ledger', 'SELECT * FROM meta ORDER BY key')).toEqual(before);
    },
  );

  it('says so when the environment has no such slot, before it touches a database', async () => {
    expect(await start('--env', 'staging', '--slots', '1,2')).toBe(1);
    expect(lines).toEqual(['wrangler.jsonc has no RECEIPTS_2 for staging.']);
    expect(ran).toEqual([]);
  });

  it.each([
    [['--env', 'prod']],
    [['--env', '']],
    [['--slots', '']],
    [['--slots', '0']],
    [['--slots', '1,1']],
    [['--slots', '1;2']],
    [['dev']],
    // A folder is on this computer.
    [['--env', 'staging', '--persist-to', 'x']],
    [['--persist-to', '']],
  ])('explains itself for %j', async (args) => {
    expect(await start(...args)).toBe(2);
    expect(lines.join()).toContain('Usage: ');
    expect(ran).toEqual([]);
  });

  it('works in the folder it is given, and in the usual one without', async () => {
    await start('--env', 'e2e', '--persist-to', 'some folder', '--slots', '1');
    expect(new Set(ran.map((each) => each.persistTo))).toEqual(new Set([resolve('some folder')]));
    ran = [];
    await start('--slots', '1');
    expect(new Set(ran.map((each) => each.persistTo))).toEqual(new Set([undefined]));
  });

  it('says that wrangler failed', async () => {
    const fails = (): Promise<unknown> => Promise.reject(new Error('wrangler d1 execute failed'));
    expect(await seed([], { execute: fails, print })).toBe(1);
    expect(lines).toEqual(['wrangler d1 execute failed']);
  });
});

describe('the databases of this computer', () => {
  /** A wrangler that writes down each call and answers a seed with the rows it asked for. */
  const FAKE = `
const { appendFileSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
appendFileSync(join(__dirname, 'calls.txt'), JSON.stringify(args) + '\\n');
if (args[2] === 'apply') {
  // It tells the reason on the other output.
  console.log('a list of migrations');
  console.error('near "TABL": syntax error');
  process.exit(args.includes('--env=e2e') && process.env.FAIL_APPLY ? 1 : 0);
}
const meta = { environment: 'dev', firebase_issuer: 'https://securetoken.google.com/demo-pitchkin', app_origin: 'http://localhost:5173' };
const slot = Number(/receipts-(\\d)/.exec(args[2])?.[1] ?? 0);
const sql = readFileSync(args.find((arg) => arg.startsWith('--file=')).slice(7), 'utf8');
const results = sql.includes('receipt_slots') ? [1, 2].map((n) => ({ slot: n, binding: 'RECEIPTS_' + n })) : slot ? [{ environment: 'dev', slot }] : Object.entries(meta).map(([key, value]) => ({ key, value }));
console.log(JSON.stringify([{ results }]));
`;
  let folder = '';
  let entry = '';
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'pitchkin db '));
    entry = join(folder, 'wrangler.cjs');
    writeFileSync(entry, FAKE);
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const calls = (): string[][] => {
    const file = join(folder, 'calls.txt');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
  };
  /** The calls without the names of the files of SQL. */
  const shape = (): string[] =>
    calls().map((args) => args.filter((arg) => !arg.startsWith('--file=')).join(' '));

  /** Runs the command in a repository with migrations for the ledger and none for receipts. */
  async function ledgerOnly(args: string[]): Promise<number> {
    const repo = makeTempRepo();
    try {
      repo.write('wrangler.jsonc', readFileSync('wrangler.jsonc', 'utf8'));
      repo.write('packages/db/migrations/ledger/0001_ledger.sql', LEDGER);
      return await dbLocal(args, { entry, print, root: repo.root });
    } finally {
      repo.remove();
    }
  }

  it('get the ledger migrations and then their marks, under .wrangler/state', async () => {
    expect(await ledgerOnly([])).toBe(0);
    expect(shape()).toEqual([
      'd1 migrations apply pitchkin-ledger --env=dev --local',
      'd1 execute pitchkin-ledger --env=dev --local --json --yes',
    ]);
    // Without the option, wrangler keeps them in .wrangler/state.
    expect(calls().flat().join()).not.toContain('persist');
  });

  it('go into another folder and another environment when asked', async () => {
    const other = join(folder, 'e2e state');
    expect(await ledgerOnly(['--env', 'e2e', '--persist-to', other])).toBe(0);
    expect(shape()).toEqual([
      `d1 migrations apply pitchkin-ledger --env=e2e --local --persist-to=${other}`,
      `d1 execute pitchkin-ledger --env=e2e --local --persist-to=${other} --json --yes`,
    ]);
  });

  it('include the receipt databases, which have migrations', async () => {
    expect(await dbLocal([], { entry, print })).toBe(0);
    expect(shape()).toEqual([
      'd1 migrations apply pitchkin-ledger --env=dev --local',
      'd1 migrations apply pitchkin-receipts-1 --env=dev --local',
      'd1 migrations apply pitchkin-receipts-2 --env=dev --local',
      'd1 execute pitchkin-ledger --env=dev --local --json --yes',
      'd1 execute pitchkin-receipts-1 --env=dev --local --json --yes',
      'd1 execute pitchkin-receipts-2 --env=dev --local --json --yes',
      'd1 execute pitchkin-ledger --env=dev --local --json --yes',
    ]);
  });

  it.each([[['--env', 'staging']], [['--env', 'production']], [['--slots', '1']], [['x']]])(
    'are the only ones it works on: %j',
    async (args) => {
      expect(await dbLocal(args, { entry, print })).toBe(2);
      expect(lines.join()).toContain('Usage: ');
      expect(calls()).toEqual([]);
    },
  );

  it.each([1, 3, 4, 6])('stop after step %i of 7 when they are told to', async (step) => {
    // The one who asks gives up as soon as that step is under way, which still comes to its end.
    const signal = {
      throwIfAborted: () => {
        if (calls().length >= step) throw new Error('told to stop');
      },
    } as AbortSignal;
    expect(await dbLocal([], { entry, print, signal })).toBe(1);
    expect(calls()).toHaveLength(step);
  });

  it('are not marked when a migration fails, and what wrangler said is shown', async () => {
    process.env['FAIL_APPLY'] = '1';
    try {
      expect(await dbLocal(['--env', 'e2e'], { entry, print })).toBe(1);
    } finally {
      delete process.env['FAIL_APPLY'];
    }
    expect(calls()).toHaveLength(1);
    expect(lines.join('\n')).toContain('near "TABL": syntax error');
    expect(lines.join('\n')).toContain('a list of migrations');
  });
});
