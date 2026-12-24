import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { d1Execute, d1Migrate, type D1Target } from '../lib/wrangler.mjs';

/** A wrangler that answers with how it was called, or fails as the file it is given says. */
const FAKE = `
const args = process.argv.slice(2);
const { WRANGLER_HIDE_BANNER, WRANGLER_SEND_METRICS } = process.env;
if (args.some((arg) => arg.includes('noisy'))) console.error('warning: SENTINEL');
if (args.some((arg) => arg.includes('fail'))) {
  console.log('{"error":"near SENTINEL"}');
  console.error('SQL: SENTINEL');
  process.exit(3);
}
if (args.some((arg) => arg.includes('junk'))) console.log('no json SENTINEL');
else console.log(JSON.stringify([{ results: args, env: [WRANGLER_HIDE_BANNER, WRANGLER_SEND_METRICS], cwd: process.cwd() }]));
`;

let folder = '';
let entry = '';
let sqlFile = '';
/** Writes a file of SQL and gives its path. */
function sql(name: string, text: string): string {
  const file = join(folder, name);
  writeFileSync(file, text);
  return file;
}
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'pitchkin-wrangler-'));
  entry = sql('wrangler.cjs', FAKE);
  sqlFile = sql('read me & more.sql', 'SELECT "a" FROM b;\nSELECT 1;');
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const TAIL = ['--json', '--yes'];
const run = (target: D1Target, file = sqlFile, persistTo?: string): Promise<unknown> =>
  d1Execute(target, 'pitchkin-ledger', file, {
    entry,
    ...(persistTo === undefined ? {} : { persistTo }),
  });
/** The arguments wrangler was given. */
const argsOf = async (answer: Promise<unknown>): Promise<unknown> =>
  ((await answer) as { results: unknown }[])[0]?.results;

describe('running SQL through wrangler', () => {
  it.each<[D1Target, string]>([
    ['local', 'dev'],
    ['e2e', 'e2e'],
  ])('works on this computer for %s, in the folder it is given', async (target, env) => {
    const start = ['d1', 'execute', 'pitchkin-ledger', `--env=${env}`, '--local'];
    const file = `--file=${sqlFile}`;
    expect(await argsOf(run(target))).toEqual([...start, file, ...TAIL]);
    expect(await argsOf(run(target, sqlFile, folder))).toEqual([
      ...start,
      `--persist-to=${folder}`,
      file,
      ...TAIL,
    ]);
  });

  it.each<[D1Target, string]>([
    ['staging', '--env=staging'],
    ['production', '--env='],
  ])('works on Cloudflare for %s, and never in a folder', async (target, env) => {
    expect(await argsOf(run(target))).toEqual([
      'd1',
      'execute',
      'pitchkin-ledger',
      env,
      '--remote',
      // The rows of a file run on Cloudflare do not come back; those of a command do.
      '--command=SELECT "a" FROM b;\nSELECT 1;',
      ...TAIL,
    ]);
    await expect(run(target, sqlFile, folder)).rejects.toThrow('persistTo');
  });

  it('sends no usage data and shows no banner', async () => {
    expect(await run('local')).toMatchObject([{ env: ['true', 'false'] }]);
  });

  it('uses the settings of this repository, whatever folder it is called from', () => {
    const lib = new URL('../lib/wrangler.mjs', import.meta.url).href;
    const [file, own] = [JSON.stringify(sqlFile), JSON.stringify(entry)];
    const script = sql(
      'elsewhere.mjs',
      `import { d1Execute } from ${JSON.stringify(lib)};
      const [answer] = await d1Execute('local', 'pitchkin-ledger', ${file}, { entry: ${own} });
      console.log(answer.cwd);`,
    );
    const { stdout } = spawnSync(process.execPath, [script], { cwd: folder, encoding: 'utf8' });
    expect(stdout.trim()).toBe(resolve('.'));
  });

  it('refuses a target, a database or a text it does not know', async () => {
    await expect(run('prod' as D1Target)).rejects.toThrow('target');
    await expect(run('toString' as D1Target)).rejects.toThrow('target');
    await expect(d1Execute('local', '--remote', sqlFile, { entry })).rejects.toThrow('database');
    await expect(run('production', sql('long.sql', 'x'.repeat(20_001)))).rejects.toThrow('long');
  });

  it('shows nothing of what wrangler writes to the terminal', () => {
    const lib = new URL('../lib/wrangler.mjs', import.meta.url).href;
    const call = [sql('noisy.sql', 'SELECT 1;'), sql('fail.sql', 'SELECT 1;')].map(
      (file) =>
        `await d1Execute('local', 'pitchkin-ledger', ${JSON.stringify(file)}, { entry }).catch(() => {});`,
    );
    const script = sql(
      'caller.mjs',
      [
        `import { d1Execute, d1Migrate } from ${JSON.stringify(lib)};`,
        `const entry = ${JSON.stringify(entry)};`,
        ...call,
        `console.log('done');`,
      ].join('\n'),
    );
    const { stdout, stderr } = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(stdout.trim()).toBe('done');
    expect(stderr).toBe('');
  });

  it.each(['fail.sql', 'junk.sql'])(
    'fails on %s without a word of what wrangler said',
    async (name) => {
      const error: unknown = await run('local', sql(name, 'SELECT 1;')).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      const { message, cause, stack } = error as Error;
      expect(message).toMatch(/^wrangler d1 execute .*pitchkin-ledger \(local\)/);
      expect(cause).toBeUndefined();
      expect(JSON.stringify([message, stack, error])).not.toContain('SENTINEL');
    },
  );
});

describe('applying migrations', () => {
  it('gives the reason of a failure, which wrangler writes as an error', async () => {
    await expect(d1Migrate('local', 'any-fail', { entry })).rejects.toThrow('SQL: SENTINEL');
  });

  it('never does it to a database that is not on this computer', async () => {
    for (const target of ['staging', 'production'] as unknown as 'local'[])
      await expect(d1Migrate(target, 'any', { entry: 'no-such-file' })).rejects.toThrow(
        'on this computer only',
      );
  });
});
