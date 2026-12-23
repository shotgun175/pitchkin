import { spawnSync } from 'node:child_process';
import { createPublicKey, sign, verify, type JsonWebKey } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main as devVars } from '../gen-dev-vars.mjs';
import { main as genSecret } from '../gen-secret.mjs';
import { main as genVapid } from '../gen-vapid.mjs';
import { pipeSecret } from '../lib/secret-pipe.mjs';

/** A wrangler that writes down how it was called and what came on its standard input. */
const FAKE = `
const { readFileSync, writeFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const input = readFileSync(0, 'utf8');
const { WRANGLER_LOG_PATH, WRANGLER_SEND_METRICS } = process.env;
writeFileSync(join(WRANGLER_LOG_PATH, 'wrangler.log'), input);
const seen = { args: process.argv.slice(2), input, folder: WRANGLER_LOG_PATH, metrics: WRANGLER_SEND_METRICS,
  inEnv: Object.values(process.env).includes(input) };
writeFileSync(join(__dirname, 'seen.json'), JSON.stringify(seen));
console.log('Creating the secret ' + input);
console.error('and again ' + input);
process.exit(existsSync(join(__dirname, 'fail')) ? 3 : 0);
`;
type Seen = { args: string[]; input: string; folder: string; metrics: string; inEnv: boolean };

let folder = '';
let entry = '';
let lines: string[] = [];
const print = (line: string): void => void lines.push(line);
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'pitchkin secrets '));
  entry = join(folder, 'wrangler.cjs');
  writeFileSync(entry, FAKE);
  lines = [];
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** What the fake wrangler saw; null when it never ran. */
const seen = (): Seen | null => {
  const file = join(folder, 'seen.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Seen) : null;
};

/** Says whether a public key, as an uncompressed point, belongs to a private key. */
function isPair(jwk: JsonWebKey, point: string): boolean {
  const bytes = Buffer.from(point, 'base64url');
  const [x, y] = [bytes.subarray(1, 33), bytes.subarray(33)].map((each) =>
    each.toString('base64url'),
  );
  const text = Buffer.from('x');
  const signature = sign('sha256', text, { key: jwk, format: 'jwk' });
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' });
  return bytes.length === 65 && bytes[0] === 4 && verify('sha256', text, key, signature);
}

describe('piping a secret into wrangler', () => {
  const VALUE = 'not-a-real-secret-0123456789';

  it('gives the value on standard input only, and says no more than its name', async () => {
    const config = join(folder, 'wrangler.jsonc');
    const said = await pipeSecret('SERVER_KEY', VALUE, { config, env: 'staging', entry });
    expect(said).toBe('SERVER_KEY set');
    const call = seen();
    expect(call?.input).toBe(VALUE);
    expect(call?.args).toEqual([
      'secret',
      'put',
      'SERVER_KEY',
      `--config=${config}`,
      '--env=staging',
    ]);
    expect(call?.inEnv).toBe(false);
    expect(call?.metrics).toBe('false');
  });

  it("keeps wrangler's own log in a folder that is gone afterwards, also after a failure", async () => {
    await pipeSecret('SERVER_KEY', VALUE, { config: 'x', env: '', entry });
    const first = seen()?.folder ?? '';
    expect(first.startsWith(tmpdir())).toBe(true);
    expect(existsSync(first)).toBe(false);
    writeFileSync(join(folder, 'fail'), '');
    const error: unknown = await pipeSecret('SERVER_KEY', VALUE, {
      config: 'x',
      env: '',
      entry,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const { message, cause, stack } = error as Error;
    expect(message).toBe('wrangler did not set SERVER_KEY (exit code 3)');
    expect(cause).toBeUndefined();
    expect(stack).not.toContain(VALUE);
    expect(seen()?.folder).not.toBe(first);
    expect(existsSync(seen()?.folder ?? '')).toBe(false);
  });

  it('lets nothing through that wrangler prints', () => {
    const lib = pathToFileURL(resolve('scripts/lib/secret-pipe.mjs')).href;
    const options = JSON.stringify({ config: 'x', env: '', entry });
    const text = `import { pipeSecret } from '${lib}';
console.log(await pipeSecret('SERVER_KEY', '${VALUE}', ${options}));`;
    const script = join(folder, 'run.mjs');
    writeFileSync(script, text);
    const { stdout, stderr } = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect([stdout, stderr]).toEqual(['SERVER_KEY set\n', '']);
    expect(seen()?.input).toBe(VALUE);
  });

  it.each([
    ['server_key', 'x'],
    ['--env', 'x'],
    ['SERVER_KEY', ''],
    ['SERVER_KEY', 'two\nlines'],
  ])('refuses the name %j with the value %j', async (name, value) => {
    await expect(pipeSecret(name, value, { config: 'x', env: '', entry })).rejects.toThrow();
    expect(seen()).toBeNull();
  });
});

describe('making the secrets of a Worker', () => {
  it('sets a new server key of 32 random bytes each time', async () => {
    const keys: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      expect(await genSecret(['--env', 'staging'], { entry, print })).toBe(0);
      keys.push(seen()?.input ?? '');
    }
    for (const key of keys) expect(Buffer.from(key, 'base64url')).toHaveLength(32);
    expect(keys[0]).toMatch(/^[\w-]{43}$/);
    expect(keys[0]).not.toBe(keys[1]);
    expect(lines).toEqual(['SERVER_KEY set', 'SERVER_KEY set']);
    expect(seen()?.args).toEqual([
      'secret',
      'put',
      'SERVER_KEY',
      `--config=${resolve('wrangler.jsonc')}`,
      '--env=staging',
    ]);
  });

  it('sets a private key for push messages and shows the public one of the pair', async () => {
    expect(await genVapid(['--env', 'production'], { entry, print })).toBe(0);
    const { input = '', args = [] } = seen() ?? {};
    const jwk = JSON.parse(input) as JsonWebKey;
    expect(args.slice(2, 3)).toEqual(['VAPID_PRIVATE_KEY']);
    // Production is the top level of the file, which an empty name says.
    expect(args.at(-1)).toBe('--env=');
    expect(lines[0]).toBe('VAPID_PRIVATE_KEY set');
    const point = lines[1]?.split(' ').at(-1) ?? '';
    expect(lines[1]).toBe(`VAPID_PUBLIC_KEY ${point}`);
    expect(isPair(jwk, point)).toBe(true);
    expect(jwk.d).toMatch(/^[\w-]{43}$/);
    expect(lines.join('\n')).not.toContain(jwk.d);
  });

  it('takes another Worker by its config, where the environment may be none', async () => {
    const worker = join(folder, 'wrangler.jsonc');
    const args = ['--worker', worker, '--env', ''];
    expect(await genSecret([...args, '--name', 'OTHER_KEY'], { entry, print })).toBe(0);
    expect(seen()?.args.slice(2)).toEqual(['OTHER_KEY', `--config=${worker}`, '--env=']);
    expect(await genVapid(args, { entry, print })).toBe(0);
    expect(seen()?.args.slice(2)).toEqual(['VAPID_PRIVATE_KEY', `--config=${worker}`, '--env=']);
  });

  it.each([
    [[]],
    [['--env']],
    // An empty name would be production, and may be a variable that was never set.
    [['--env', '']],
    [['--env', 'dev']],
    [['--env', 'prod']],
    [['--env', 'staging', 'more']],
    [['--env', '--x', '--worker', 'a']],
    [['--worker', 'a']],
  ])('explains itself for %j and sets nothing', async (args) => {
    expect(await genSecret(args, { entry, print })).toBe(2);
    expect(await genVapid(args, { entry, print })).toBe(2);
    expect(lines.every((line) => line.startsWith('Usage: node scripts/gen-'))).toBe(true);
    expect(seen()).toBeNull();
  });

  it('never puts random bytes in the place of a secret that is made another way', async () => {
    for (const name of ['VAPID_PRIVATE_KEY', 'CF_ANALYTICS_TOKEN'])
      expect(await genSecret(['--env', 'staging', '--name', name], { entry, print })).toBe(2);
    expect(seen()).toBeNull();
  });

  it('says that it failed, and nothing of the value', async () => {
    writeFileSync(join(folder, 'fail'), '');
    expect(await genSecret(['--env', 'staging'], { entry, print })).toBe(1);
    expect(await genVapid(['--env', 'staging'], { entry, print })).toBe(1);
    expect(lines).toEqual([
      'wrangler did not set SERVER_KEY (exit code 3)',
      'wrangler did not set VAPID_PRIVATE_KEY (exit code 3)',
    ]);
  });
});

describe('the keys of this computer', () => {
  const file = (): string => join(folder, '.dev.vars');
  /** The names and values of the file. */
  const vars = (): Map<string, string> =>
    new Map(
      readFileSync(file(), 'utf8')
        .split('\n')
        .filter((line) => line !== '' && !line.startsWith('#'))
        .map((line) => {
          const at = line.indexOf('=');
          return [line.slice(0, at), line.slice(at + 1).replace(/^'(.*)'$/, '$1')];
        }),
    );

  it('are three, and only their names are shown', () => {
    expect(devVars([], { folder, print })).toBe(0);
    const made = vars();
    expect([...made.keys()]).toEqual(['SERVER_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_PUBLIC_KEY']);
    expect(Buffer.from(made.get('SERVER_KEY') ?? '', 'base64url')).toHaveLength(32);
    const jwk = JSON.parse(made.get('VAPID_PRIVATE_KEY') ?? '') as JsonWebKey;
    expect(isPair(jwk, made.get('VAPID_PUBLIC_KEY') ?? '')).toBe(true);
    for (const name of made.keys()) expect(lines.join('\n')).toContain(name);
    for (const value of [...made.values(), jwk.d, jwk.x])
      expect(lines.join('\n')).not.toContain(value);
  });

  it('stay as they are the second time, unless --force asks for new ones', () => {
    devVars([], { folder, print });
    const first = readFileSync(file(), 'utf8');
    lines = [];
    expect(devVars([], { folder, print })).toBe(1);
    expect(readFileSync(file(), 'utf8')).toBe(first);
    expect(lines.join()).toContain('--force');
    expect(devVars(['--force'], { folder, print })).toBe(0);
    expect(readFileSync(file(), 'utf8')).not.toBe(first);
    expect([...vars().keys()]).toHaveLength(3);
  });

  it('are not made for an argument it does not know', () => {
    expect(devVars(['--forse'], { folder, print })).toBe(2);
    expect(existsSync(file())).toBe(false);
  });
});
