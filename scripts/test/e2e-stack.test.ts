import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InviteCheckSchema, parseWith } from '@pitchkin/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appPort,
  BLOCK_SIZE,
  BLOCKS,
  handOut,
  inviteOf,
  OWNER_INVITE,
  takeBlock,
} from '../../e2e/stack.ts';
import { runStack, seedStatements } from '../e2e-stack.mjs';

let folder = '';
let lines: string[] = [];
const print = (line: string): void => void lines.push(line);
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'pitchkin stack '));
  lines = [];
  gone.clear();
});
afterEach(async () => {
  const survivors = pids().filter(alive);
  for (const pid of survivors) process.kill(pid, 'SIGKILL');
  await until(() => !survivors.some(alive));
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  expect(survivors).toEqual([]);
});

/** Waits until something holds. */
async function until(holds: () => boolean): Promise<void> {
  while (!holds()) await new Promise((done) => setTimeout(done, 20));
}
/** The processes that said who they are, and the folders that they were given. */
const pids = (): number[] =>
  lines.flatMap((line) => Number(/pid (\d+)$/.exec(line)?.[1] ?? 0) || []);
const keyFiles = (): string[] =>
  lines.flatMap((line) => /\[worker\] keys (.+)$/.exec(line)?.[1] ?? []);
/** Those that were seen to be gone. Their numbers may be those of somebody else's processes by now. */
const gone = new Set<number>();
const alive = (pid: number): boolean => {
  if (gone.has(pid)) return false;
  try {
    return process.kill(pid, 0);
  } catch {
    gone.add(pid);
    return false;
  }
};

const EVERY = Array.from({ length: BLOCKS * BLOCK_SIZE }, (_, index) => inviteOf(index));

describe('the invites', () => {
  it('are 20,000 different ones, the same in every run', () => {
    expect(EVERY).toHaveLength(20_000);
    expect(new Set(EVERY.map(({ id }) => id)).size).toBe(20_000);
    expect(new Set(EVERY.map(({ secret }) => secret)).size).toBe(20_000);
    const all = createHash('sha256').update(JSON.stringify([...EVERY, OWNER_INVITE]));
    expect(all.digest('hex')).toMatchInlineSnapshot(
      `"b16566da0b7bc9c11d34ae0016c23be2f07a193bf0a329ab0bbd283abbe42828"`,
    );
  });

  it('look like those that the Worker takes, the one of the owner too', () => {
    for (const { id, secret, path } of [...EVERY, OWNER_INVITE]) {
      expect(parseWith(InviteCheckSchema, { id, secret }).ok).toBe(true);
      expect(path).toBe(`/i/${id}#${secret}`);
    }
    expect(OWNER_INVITE.id).toBe('owner');
  });
});

describe('the SQL', () => {
  const statements = seedStatements(5173);
  const sql = statements.join('\n');
  /** Looks for a text without handing 4 MB to a message, which takes minutes to write. */
  const holds = (text: string, where = sql): boolean => where.includes(text);

  it('fits what D1 takes in one statement', () => {
    for (const statement of statements) {
      expect(Buffer.byteLength(statement)).toBeLessThan(100_000);
      expect(statement.trimEnd().indexOf(';')).toBe(statement.trimEnd().length - 1);
    }
  });

  it('stores the hash of each secret, and no secret', () => {
    const hash = (text: string, form: 'hex' | 'base64url'): string =>
      createHash('sha256').update(text).digest(form);
    for (const { id, secret } of [inviteOf(0), inviteOf(19_999)])
      expect(holds(`('${id}', X'${hash(secret, 'hex')}', `)).toBe(true);
    expect(sql.match(/, X'[0-9a-f]{64}', /g)?.length).toBe(20_000);
    expect(holds(`('owner_invite_hash', '${hash(OWNER_INVITE.secret, 'base64url')}')`)).toBe(true);
    // Every secret is as long as that hash, and there is nothing else of that length.
    expect(sql.match(/(?<![\w-])[\w-]{43}(?![\w-])/g)?.length).toBe(1);
  });

  it('marks the ledger for the port that was asked for', () => {
    const update = (port: number): string =>
      `UPDATE meta SET value = 'http://localhost:${port}' WHERE key = 'app_origin';`;
    expect(holds(update(5173))).toBe(true);
    expect(holds(update(6200), seedStatements(6200).join(''))).toBe(true);
    expect(() => seedStatements(Number.NaN)).toThrow('app_origin');
  });
});

describe('the port of the app', () => {
  it('is 5173, or the one of E2E_PORT', () => {
    expect(appPort('')).toBe(5173);
    expect(appPort('6200')).toBe(6200);
    for (const wrong of ['80', '70000', '6200x', ' 6200', '6e3', '-1'])
      expect(() => appPort(wrong), wrong).toThrow('E2E_PORT');
  });
});

describe('the blocks', () => {
  it('are taken one after another, each once, and handed out invite by invite', () => {
    const [one, two] = [handOut(folder), handOut(folder)];
    expect(one()).toEqual(inviteOf(0));
    expect(two()).toEqual(inviteOf(BLOCK_SIZE));
    for (let index = 1; index < BLOCK_SIZE; index += 1) expect(one()).toEqual(inviteOf(index));
    expect(one()).toEqual(inviteOf(2 * BLOCK_SIZE));
    expect(readdirSync(folder).sort()).toEqual(['0', '1', '2']);
  });

  it('run out with a message, and a folder that is missing is no block that is taken', () => {
    for (let block = 0; block < BLOCKS; block += 1) mkdirSync(join(folder, String(block)));
    expect(() => takeBlock(folder)).toThrow('every end-to-end invite is used');
    expect(() => takeBlock(join(folder, 'missing'))).toThrow('ENOENT');
  });

  it('never go to two processes that ask at the same time', async () => {
    const stack = new URL('../../e2e/stack.ts', import.meta.url).href;
    const file = join(folder, 'taker.mjs');
    const taken = join(folder, 'taken');
    mkdirSync(taken);
    const each = 60;
    // Each says that it is ready and starts at the same signal, or one is done before the other begins.
    writeFileSync(
      file,
      `import { takeBlock } from ${JSON.stringify(stack)};
       console.log('ready');
       process.stdin.once('data', () => {
         const mine = [];
         for (let n = 0; n < ${each}; n += 1) mine.push(takeBlock(${JSON.stringify(taken)}));
         console.log(JSON.stringify(mine));
         process.exit(0);
       });`,
    );
    const takers = [0, 1].map(() => {
      const child = spawn(process.execPath, [file], { stdio: ['pipe', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.setEncoding('utf8').on('data', (text: string) => (out += text));
      return { child, out: () => out, ended: new Promise((done) => child.once('close', done)) };
    });
    await until(() => takers.every(({ out }) => out().includes('ready')));
    for (const { child } of takers) child.stdin.write('go');
    await Promise.all(takers.map(({ ended }) => ended));
    const lists = takers.map(({ out }) => JSON.parse(out().split('\n')[1] ?? '') as number[]);
    expect(new Set(lists.flat()).size).toBe(2 * each);
    // Both got some while the other one was at it, so they did meet.
    expect(lists.every((list) => Math.max(...list) - Math.min(...list) >= each)).toBe(true);
  });
});

describe('the settings of Playwright', () => {
  afterEach(() => vi.unstubAllEnvs());
  /** Reads the settings as a run with these variables does. */
  async function settings(env: Record<string, string>) {
    for (const name of ['CI', 'E2E_SCOPE', 'E2E_PORT']) vi.stubEnv(name, env[name] ?? '');
    vi.resetModules();
    // The type of the file would bring the page's own names in here.
    const file: string = '../../e2e/playwright.config.ts';
    const { default: config } = (await import(file)) as { default: Record<string, unknown> };
    return config;
  }

  it('starts a stack of its own, stops it kindly where that works, and never takes one that is there', async () => {
    const { webServer, use } = await settings({});
    expect(webServer).toEqual({
      command: 'node scripts/e2e-stack.mjs',
      cwd: join(import.meta.dirname, '..', '..'),
      url: 'http://localhost:5173/api/health',
      timeout: 120_000,
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
    });
    expect(use).toMatchObject({ baseURL: 'http://localhost:5173' });
    expect((await settings({ E2E_PORT: '6200' })).use).toMatchObject({
      baseURL: 'http://localhost:6200',
    });
  });

  it('lets a pull request retry once, and fails the full run for a test that needed it', async () => {
    expect(await settings({})).toMatchObject({ retries: 0, failOnFlakyTests: false });
    expect(await settings({ CI: 'true' })).toMatchObject({ retries: 1, failOnFlakyTests: false });
    expect(await settings({ CI: 'true', E2E_SCOPE: 'full' })).toMatchObject({
      ...{ retries: 1, failOnFlakyTests: true },
    });
  });
});

/** A server that says who it is and answers at a port, and starts one more, as wrangler does. */
const SERVER = `
const { spawn } = require('node:child_process');
const [, , port, keys] = process.argv;
if (keys) console.log('keys ' + keys);
console.log('pid ' + process.pid);
if (port !== 'child') {
  spawn(process.execPath, [__filename, 'child'], { stdio: 'inherit', windowsHide: true });
  require('node:http').createServer((_, answer) => answer.end('ok')).listen(+port, '127.0.0.1');
}
setInterval(() => {}, 1000);
`;

/** A port that nobody uses. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

describe('running the stack', () => {
  let file = '';
  let ports = { app: 0, emulator: 0 };
  beforeEach(async () => {
    file = join(folder, 'server.cjs');
    writeFileSync(file, SERVER);
    ports = { app: await freePort(), emulator: await freePort() };
  });
  // Not in the folder itself: Windows deletes none that a process has just worked in.
  const part = (name: string, ...args: string[]) => ({
    name,
    args: [file, ...args],
    cwd: tmpdir(),
    env: {},
  });
  const stack = (more: Partial<Parameters<typeof runStack>[0]> = {}) => ({
    ports,
    emulator: part('emulator', String(ports.emulator)),
    worker: (keys: string) => part('worker', String(ports.app), keys),
    prepare: (): Promise<void> => Promise.resolve(),
    print,
    terminal: new EventEmitter(),
    ...more,
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'])(
    'ends both servers, what they started, and the keys on %s',
    async (signal) => {
      const terminal = new EventEmitter();
      const done = runStack(stack({ terminal }));
      await until(() => pids().length === 4);
      const [keys = ''] = keyFiles();
      expect(existsSync(keys)).toBe(true);
      terminal.emit(signal);
      expect(await done).toBe(0);
      await until(() => !pids().some(alive));
      expect(existsSync(join(keys, '..'))).toBe(false);
      expect(terminal.listenerCount(signal)).toBe(0);
    },
  );

  it.each(['app', 'emulator'] as const)(
    'does nothing when the port of the %s is taken',
    async (name) => {
      const server = createServer();
      await new Promise<void>((done) => server.listen(ports[name], '127.0.0.1', done));
      const prepare = vi.fn(() => Promise.resolve());
      expect(await runStack(stack({ prepare }))).toBe(1);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(`Port ${ports[name]} is taken`);
      expect(prepare).not.toHaveBeenCalled();
      await new Promise((done) => server.close(done));
    },
  );

  it('starts the Worker when the databases are ready and the emulator answers, not before', async () => {
    let ready = (): void => undefined;
    const terminal = new EventEmitter();
    const prepare = (): Promise<void> => new Promise((done) => (ready = done));
    const done = runStack(stack({ prepare, terminal }));
    await until(() => pids().length === 2);
    await new Promise((later) => setTimeout(later, 300));
    expect(keyFiles()).toEqual([]);
    ready();
    await until(() => pids().length === 4);
    terminal.emit('SIGINT');
    expect(await done).toBe(0);
    await until(() => !pids().some(alive));
  });

  it('ends the emulator when the databases cannot be made, and says why', async () => {
    const prepare = async (): Promise<void> => {
      await until(() => pids().length === 2);
      throw new Error('no database');
    };
    expect(await runStack(stack({ prepare }))).toBe(1);
    expect(lines).toContain('no database');
    expect(keyFiles()).toEqual([]);
    await until(() => !pids().some(alive));
  });

  it('stops waiting for an emulator that ended', async () => {
    const gone = { ...part('emulator'), args: ['-e', 'process.exit(3)'] };
    expect(await runStack(stack({ emulator: gone }))).toBe(1);
    expect(lines).toContain('emulator stopped (exit code 3), so everything stops.');
    expect(keyFiles()).toEqual([]);
  });

  it('starts no Worker when it was stopped before', async () => {
    const terminal = new EventEmitter();
    const prepare = async (): Promise<void> => {
      await until(() => pids().length === 2);
      terminal.emit('SIGTERM');
    };
    expect(await runStack(stack({ prepare, terminal }))).toBe(0);
    expect(keyFiles()).toEqual([]);
    await until(() => !pids().some(alive));
  });

  it('leaves nothing behind when it is killed and can do nothing itself', async () => {
    const script = join(folder, 'stack.mjs');
    const url = new URL('../e2e-stack.mjs', import.meta.url).href;
    const { emulator } = stack();
    writeFileSync(
      script,
      `import { runStack } from ${JSON.stringify(url)};
       const emulator = ${JSON.stringify(emulator)};
       const worker = (keys) => ({ ...emulator, name: 'worker', args: [emulator.args[0], '${ports.app}', keys] });
       const print = (line) => console.log(line);
       await runStack({ ports: ${JSON.stringify(ports)}, emulator, worker, prepare: async () => {}, print });`,
    );
    const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let rest = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      const parts = (rest + text).split(/\r?\n/);
      rest = parts.pop() ?? '';
      lines.push(...parts);
    });
    await until(() => pids().length === 4);
    const [keys = ''] = keyFiles();
    expect(existsSync(keys)).toBe(true);
    child.kill('SIGKILL');
    await until(() => !pids().some(alive) && !existsSync(join(keys, '..')));
  });
});
