import { builtinModules } from 'node:module';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint();
const RESTRICTIONS = [
  'no-console',
  'no-restricted-globals',
  'no-restricted-imports',
  'no-restricted-properties',
  'no-restricted-syntax',
];
/** Pitchkin's own rules, from the plugin in the config. */
const OWN_RULES = ['pitchkin/no-joined-sql'];

/** Lints code as if it lived at `path`, using only the restriction and own rules the real config sets there. */
async function ruleIds(path: string, code: string): Promise<string[]> {
  const config = (await eslint.calculateConfigForFile(path)) as {
    rules?: Record<string, Linter.RuleEntry>;
    plugins?: Record<string, ESLint.Plugin>;
  };
  const rules: Linter.RulesRecord = {};
  for (const name of [...RESTRICTIONS, ...OWN_RULES]) {
    const entry = config.rules?.[name];
    if (entry !== undefined) rules[name] = entry;
  }
  const linter = new Linter({ configType: 'flat' });
  const messages = linter.verify(
    code,
    [
      {
        files: ['**/*.ts'],
        languageOptions: {
          parser: tseslint.parser as unknown as Linter.Parser,
          sourceType: 'module',
        },
        plugins: config.plugins?.['pitchkin'] ? { pitchkin: config.plugins['pitchkin'] } : {},
        rules,
      },
    ],
    { filename: 'probe.ts' },
  );
  return messages.map((message) => message.ruleId ?? `fatal: ${message.message}`);
}

describe('eslint.config.js (spec 12.2)', () => {
  it('bans the wall clock and randomness outside the ports', async () => {
    expect(await ruleIds('packages/engine/src/fold.ts', 'export const t = Date.now();')).toEqual([
      'no-restricted-properties',
    ]);
    expect(
      await ruleIds('apps/worker/src/handlers/sync.ts', 'export const t = new Date();'),
    ).toEqual(['no-restricted-syntax']);
    expect(
      await ruleIds(
        'apps/worker/src/ports/rng.ts',
        'export const draw = (): number => Math.random();',
      ),
    ).toEqual([]);
    expect(
      await ruleIds(
        'apps/worker/src/ports/clock.ts',
        'export const now = (): number => Date.now();',
      ),
    ).toEqual([]);
  });

  it('sees the clock and randomness behind globalThis and performance.now()', async () => {
    const reads = [
      'globalThis.crypto.randomUUID()',
      'globalThis.crypto.getRandomValues(new Uint8Array(4))',
      'globalThis.Math.random()',
      'globalThis.Date.now()',
      'new globalThis.Date()',
      'performance.now()',
      'globalThis.performance.now()',
    ];
    for (const path of [
      'apps/worker/src/handlers/sync.ts',
      'apps/web/src/lib/x.ts',
      'packages/engine/src/money/x.ts',
      'e2e/specs/x.spec.ts',
    ])
      for (const read of reads)
        expect(await ruleIds(path, `export const x = ${read};`), `${path}: ${read}`).toHaveLength(
          1,
        );
    expect(
      await ruleIds(
        'apps/worker/src/handlers/sync.ts',
        'export const x = globalThis.crypto.subtle; export const y = new globalThis.Date(0);',
      ),
    ).toEqual([]);
  });

  it('gives the clock adapter only the clock and the rng adapter only randomness', async () => {
    const clock = [
      'Date.now()',
      'new Date()',
      'performance.now()',
      'globalThis.performance.now()',
      'globalThis.Date.now()',
    ];
    const random = [
      'Math.random()',
      'crypto.randomUUID()',
      'crypto.getRandomValues(new Uint8Array(4))',
      'globalThis.crypto.randomUUID()',
    ];
    for (const ports of ['apps/worker/src/ports', 'apps/web/src/lib/ports', 'e2e/ports']) {
      const found = async (file: string, call: string): Promise<number> =>
        (await ruleIds(`${ports}/${file}`, `export const x = ${call};`)).length;
      for (const call of clock) {
        expect(await found('clock.ts', call), `${ports}/clock.ts: ${call}`).toBe(0);
        expect(await found('rng.ts', call), `${ports}/rng.ts: ${call}`).toBe(1);
      }
      for (const call of random) {
        expect(await found('clock.ts', call), `${ports}/clock.ts: ${call}`).toBe(1);
        expect(await found('rng.ts', call), `${ports}/rng.ts: ${call}`).toBe(0);
      }
    }
  });

  it('keeps every end-to-end test behind the proxy that records (spec 12.1)', async () => {
    const guarded = [
      ...['e2e/specs/x.spec.ts', 'e2e/specs-policy/x.spec.ts', 'e2e/people.ts'],
      ...['js', 'mjs', 'cjs', 'jsx', 'mts', 'cts', 'tsx'].map((end) => `e2e/specs/x.spec.${end}`),
    ];
    const free = ['e2e/fixtures.ts', 'e2e/playwright.config.ts', 'e2e/policy.config.ts'];
    for (const code of [
      "import { test } from '@playwright/test';",
      "import { expect, test as base } from '@playwright/test';",
      "import base from '@playwright/test';",
      "import * as playwright from '@playwright/test';",
      "import { test } from 'playwright/test';",
    ]) {
      for (const path of guarded)
        expect(await ruleIds(path, code), `${path}: ${code}`).toEqual(['no-restricted-imports']);
      for (const path of free) expect(await ruleIds(path, code), `${path}: ${code}`).toEqual([]);
    }
    for (const code of [
      "export const x = { proxy: { server: 'per-context' } };",
      "export const x = { 'proxy': undefined };",
      "export const x = { ['proxy']: undefined };",
      'export const f = (proxy: object) => ({ proxy });',
      'export const f = (x: { proxy?: object }) => { x.proxy = {}; };',
      "export const f = (x: { proxy?: object }) => { x['proxy'] = {}; };",
      "export const x = { launchOptions: { args: ['--no-proxy-server'] } };",
      "export const x = ['--proxy-server=http://127.0.0.1:1'];",
      'export const f = (list: string) => [`--proxy-bypass-list=${list}`];',
      "export const f = async () => import('@playwright/test');",
      'export const f = async () => import(`playwright/test`);',
    ]) {
      for (const path of [...guarded, 'e2e/ports/clock.ts', 'e2e/ports/rng.ts'])
        expect(await ruleIds(path, code), `${path}: ${code}`).toEqual(['no-restricted-syntax']);
      for (const path of free) expect(await ruleIds(path, code), `${path}: ${code}`).toEqual([]);
    }
    for (const path of [...guarded, ...free]) {
      expect(await ruleIds(path, 'export const t = Date.now();')).toEqual([
        'no-restricted-properties',
      ]);
      expect(await ruleIds(path, 'export const t = new Date();')).toEqual(['no-restricted-syntax']);
      expect(await ruleIds(path, 'export const n = globalThis.Math.random();')).toEqual([
        'no-restricted-syntax',
      ]);
      expect(await ruleIds(path, "import { expect, type Page } from '@playwright/test';")).toEqual(
        [],
      );
    }
  });

  it('allows console only in the logger adapter and the scripts', async () => {
    expect(await ruleIds('apps/worker/src/handlers/sync.ts', "console.log('x');")).toEqual([
      'no-console',
    ]);
    expect(await ruleIds('apps/worker/src/ports/logger.ts', "console.log('x');")).toEqual([]);
    expect(await ruleIds('scripts/changes.mjs', 'console.log(Date.now());')).toEqual([]);
  });

  it('keeps money in integers under packages/engine/src/money', async () => {
    const code =
      "const a = parseFloat('1.5'); const b = (2).toFixed(1); const c = Number('3'); const half = 0.5; const tiny = 1e-3;";
    expect(await ruleIds('packages/engine/src/money/amount.ts', code)).toEqual(
      Array(5).fill('no-restricted-syntax'),
    );
    expect(await ruleIds('packages/engine/src/fold.ts', code)).toEqual([]);
  });

  it('finds the fractions that hide from a plain look in the money folder', async () => {
    const money = (code: string): Promise<string[]> =>
      ruleIds('packages/engine/src/money/amount.ts', code);
    for (const code of [
      'export const x = 1 / 3;',
      'export const x = (n: number) => n / 100;',
      'export const x = (n: number) => { n /= 100; return n; };',
      "export const x = +'1.5';",
      'export const x = (s: string) => +s;',
      'export const x = 1_0.5;',
      'export const x = 10.0_5;',
      'export const x = .5;',
      'export const x = 1_0e-1;',
    ])
      expect(await money(code), code).toEqual(['no-restricted-syntax']);
    for (const code of [
      'export const x = (n: bigint, d: bigint) => n / d;',
      'export const x = (n: bigint) => n / 100n;',
      'export const x = 1_000 + 2;',
    ])
      expect(await money(code), code).toEqual([]);
  });

  it('bans dynamic import() under apps/worker (T10)', async () => {
    expect(
      await ruleIds(
        'apps/worker/src/app.ts',
        "export const load = async () => import('./schemas.js');",
      ),
    ).toEqual(['no-restricted-syntax']);
  });

  it('keeps Cloudflare types in the adapters under ports/', async () => {
    const code =
      "import type { D1Database } from '@cloudflare/workers-types'; export type Db = D1Database;";
    for (const folder of ['handlers', 'auth', 'push', 'jobs', 'write', 'sync'])
      expect(await ruleIds(`apps/worker/src/${folder}/x.ts`, code), folder).toEqual([
        'no-restricted-imports',
        'no-restricted-syntax',
      ]);
    expect(await ruleIds('apps/worker/src/ports/db.ts', code)).toEqual([]);
  });

  it('refuses the qualified Cloudflare types too', async () => {
    for (const code of [
      'export type E = Cloudflare.Env;',
      'export const f = (env: Cloudflare.Env): Cloudflare.Env => env;',
      'export interface E extends Cloudflare.Env { x: 1 }',
    ]) {
      const found = await ruleIds('apps/worker/src/handlers/sync.ts', code);
      expect(new Set(found), code).toEqual(new Set(['no-restricted-syntax']));
      expect(await ruleIds('apps/worker/src/ports/db.ts', code)).toEqual([]);
    }
  });

  it('keeps every statement one whole literal, with nothing added or put in (T4)', async () => {
    for (const code of [
      "export const f = (n: string) => 'SELECT * FROM t WHERE a=' + n;",
      'export const f = (n: string) => `SELECT * FROM t WHERE a=${n}`;',
      "export const sql = 'SELECT id ' + 'FROM t';",
      "export const f = (n: string) => 'UPDATE t SET a = 1' + (' WHERE b = ' + n);",
      "export const f = (cte: string) => cte + 'SELECT id FROM t';",
      'export const f = (t: string) => `REPLACE INTO ${t} VALUES (1)`;',
      'export const f = (t: string) => `\\n  WITH a AS (SELECT 1) SELECT * FROM ${t}`;',
      'export const f = (t: string) => `select id from ${t}`;',
      'export const f = (cols: string) => `select ${cols} from t`;',
      "export const f = (cols: string) => 'select ' + cols + ' from t';",
      'export const f = (t: string) => `insert into ${t} values (1)`;',
      'export const f = (t: string) => `insert or ignore into ${t} values (1)`;',
      'export const f = (t: string) => `update ${t} set a = 1`;',
      'export const f = (t: string) => `delete from ${t}`;',
      "export const f = (n: string) => 'delete from t where a = ' + n;",
      "export const sql = 'select id ' + 'from t';",
      "export const f = (ids: string[]) => `select id from t where id in (${ids.join(',')})`;",
    ])
      for (const path of ['apps/worker/src/handlers/seats.ts', 'packages/db/src/rows.ts'])
        expect(await ruleIds(path, code), code).toEqual(['pitchkin/no-joined-sql']);
    for (const code of [
      "export const sql = 'SELECT id FROM t WHERE a = ?1';",
      'export const sql = `SELECT id\n  FROM t`;',
      "export const sql = 'select id from t';",
    ])
      expect(await ruleIds('apps/worker/src/handlers/seats.ts', code), code).toEqual([]);
  });

  it('flags SQL built by joining arrays (T4)', async () => {
    const joined =
      "export const sql = (ids: string[]) => `SELECT id FROM seats WHERE id IN (${ids.map(() => '?').join(',')})`;";
    const bound =
      "export const sql = 'SELECT id FROM seats WHERE id IN (SELECT value FROM json_each(?))';";
    expect(await ruleIds('apps/worker/src/handlers/seats.ts', joined)).toEqual([
      'pitchkin/no-joined-sql',
    ]);
    expect(await ruleIds('apps/worker/src/handlers/seats.ts', bound)).toEqual([]);
  });

  it.each([
    [
      'string concatenation',
      "export const sql = (ids: string[]) => 'SELECT id FROM seats WHERE id IN (' + ids.map(() => '?').join(',') + ')';",
    ],
    [
      'concatenation to a text that starts elsewhere',
      "export const sql = (base: string, ids: string[]) => base + ' WHERE id IN (' + ids.join(',') + ')';",
    ],
    [
      'a list joined into a variable and interpolated',
      "export function sql(ids: string[]) { const list = ids.map(() => '?').join(','); return `SELECT id FROM seats WHERE id IN (${list})`; }",
    ],
    [
      'a list joined into a variable and concatenated',
      "export function sql(ids: string[]) { const list = ids.join(','); return 'DELETE FROM seats WHERE id IN (' + list + ')'; }",
    ],
    [
      'a variable assigned later, behind another one',
      "export function sql(ids: string[]) { let list = ''; list = ids.join(','); const all = `(${list})`; return `SELECT id FROM seats WHERE id IN ${all}`; }",
    ],
  ])('flags SQL built with %s', async (_name, code) => {
    for (const path of ['apps/worker/src/handlers/seats.ts', 'packages/db/src/rows.ts'])
      expect(await ruleIds(path, code), path).toEqual(['pitchkin/no-joined-sql']);
  });

  it('leaves other joins and other text in SQL alone', async () => {
    for (const code of [
      "export const path = (parts: string[]) => 'a/' + parts.join('/');",
      'export const f = (ids: string[]) => { const list = JSON.stringify(ids); return [`SELECT value FROM json_each(?1)`, list]; };',
    ])
      expect(await ruleIds('apps/worker/src/handlers/seats.ts', code), code).toEqual([]);
  });

  it('flags every way to put a value into a statement, whatever its case', async () => {
    for (const code of [
      'export const f = (t: string) => `Select * from ${t}`;',
      'export const f = (t: string) => `sElEcT a, b as c from ${t}`;',
      'export const f = (t: string) => `Delete From ${t}`;',
      'export const f = (t: string) => `DELETE FROM ${t}`;',
      'export const f = (t: string) => `UPDATE ${t} SET a = 1`;',
      'export const f = (t: string) => `INSERT INTO ${t} VALUES (1)`;',
      'export const f = (t: string) => `INSERT OR IGNORE INTO ${t} VALUES (1)`;',
      'export const f = (t: string) => `DROP TABLE ${t}`;',
      'export const f = (t: string) => `drop table if exists ${t}`;',
      'export const f = (t: string) => `DROP INDEX ${t}`;',
      'export const f = (t: string) => `PRAGMA ${t}`;',
      "export const f = (t: string) => 'pragma table_info(' + t + ')';",
      'export const f = (t: string) => `CREATE TABLE ${t} (a TEXT)`;',
      'export const f = (t: string) => `CREATE UNIQUE INDEX ${t} ON t (a)`;',
      'export const f = (t: string) => `ALTER TABLE ${t} ADD COLUMN a TEXT`;',
      "export const f = (t: string) => 'SELECT * FROM '.concat(t);",
      "export const f = (t: string) => 'SELECT '.concat('* FROM ').concat(t);",
      'export const f = (t: string) => `select id from `.concat(t);',
    ])
      for (const path of ['apps/worker/src/handlers/seats.ts', 'packages/db/src/rows.ts'])
        expect(await ruleIds(path, code), code).toEqual(['pitchkin/no-joined-sql']);
  });

  it('leaves route names, and lists of whole statements, alone', async () => {
    for (const code of [
      'export const f = (id: string) => `DELETE /api/groups/${id}`;',
      "export const f = (path: string) => 'DELETE ' + path;",
      'export const f = (path: string) => `UPDATE ${path}`;',
      'export const f = (path: string) => `INSERT ${path}`;',
      "export const f = (path: string) => 'DELETE '.concat(path);",
      "export const f = (all: string[]) => all.concat('SELECT id FROM t');",
    ])
      expect(await ruleIds('apps/worker/src/handlers/seats.ts', code), code).toEqual([]);
  });

  it('leaves sentences alone, in either case', async () => {
    for (const code of [
      "export const f = (names: string[]) => 'Select one of ' + names.join(', ');",
      "export const f = (payer: string, names: string[]) => `${payer} with ${names.join(', ')}`;",
      "export const f = (names: string[]) => 'Update for ' + names.join(', ');",
      "export const f = (codes: string[]) => 'Paid in (' + codes.join(', ') + ')';",
      'export const f = (group: string) => `Select a person from ${group}`;',
      'export const f = (name: string) => `update ${name} later`;',
      "export const f = (name: string) => 'with ' + name + ' from the lake';",
      'export const f = (name: string) => `Delete ${name} from this group?`;',
      'export const f = (n: string) => `selected ${n} from the list`;',
      "export const f = (name: string) => 'Insert a photo of ' + name + ' into the note';",
    ])
      expect(await ruleIds('packages/engine/src/text/x.ts', code), code).toEqual([]);
  });

  it('reports a floating promise, which needs type information', async () => {
    // The text stands in for a real file, because typed linting needs one that a tsconfig includes.
    const [result] = await eslint.lintText(
      'const send = async (): Promise<void> => {};\nsend();\nexport const sent = send();\n',
      { filePath: 'packages/engine/test/manifest.test.ts' },
    );
    expect(result?.messages.map(({ ruleId, line }) => ({ ruleId, line }))).toEqual([
      { ruleId: '@typescript-eslint/no-floating-promises', line: 2 },
    ]);
  }, 30_000);

  it('turns on no-floating-promises with type information (S8)', async () => {
    const config = (await eslint.calculateConfigForFile('apps/worker/src/handlers/sync.ts')) as {
      rules?: Record<string, unknown>;
      languageOptions?: { parserOptions?: { projectService?: unknown } };
    };
    const entry = config.rules?.['@typescript-eslint/no-floating-promises'];
    expect([2, 'error']).toContain(Array.isArray(entry) ? entry[0] : entry);
    expect(config.languageOptions?.parserOptions?.projectService).toBe(true);
  });

  it('keeps Node and browser APIs out of the engine and db sources (spec 7.11)', async () => {
    const nodeImport = "import { readFileSync } from 'node:fs'; export const read = readFileSync;";
    expect(await ruleIds('packages/engine/src/fold/fold.ts', nodeImport)).toEqual([
      'no-restricted-imports',
    ]);
    expect(
      await ruleIds(
        'packages/db/src/rows.ts',
        "import { join } from 'path'; export const at = join;",
      ),
    ).toEqual(['no-restricted-imports']);
    expect(
      await ruleIds('packages/engine/src/money/round.ts', 'export const env = process.env;'),
    ).toEqual(['no-restricted-globals']);
    expect(
      await ruleIds(
        'packages/engine/src/text/normalize.ts',
        'export const title = document.title;',
      ),
    ).toEqual(['no-restricted-globals']);
    expect(await ruleIds('packages/engine/test/unit/round.test.ts', nodeImport)).toEqual([]);
  });

  it('knows every Node module by its whole name and leaves files of the same name alone', async () => {
    const from = (name: string): string => `export { x } from '${name}';`;
    for (const path of ['packages/engine/src/x.ts', 'packages/db/src/x.ts']) {
      for (const name of [...builtinModules, 'node:fs', 'node:fs/promises', 'node:sqlite'])
        expect(await ruleIds(path, from(name)), name).toEqual(['no-restricted-imports']);
      for (const name of ['./process', './money/path', '../events', './fs/x', 'path-of-my-own'])
        expect(await ruleIds(path, from(name)), name).toEqual([]);
    }
  });

  it('covers every kind of source file in the engine and db folders', async () => {
    for (const name of ['x.mts', 'x.cts', 'x.js', 'x.mjs'])
      for (const folder of ['packages/engine/src', 'packages/db/src'])
        expect(await ruleIds(`${folder}/${name}`, 'export const env = process.env;'), name).toEqual(
          ['no-restricted-globals'],
        );
  });

  it('keeps the test kit out of shipped code (spec 12.11)', async () => {
    const code = "import { seededRng } from '@pitchkin/testkit'; export const rng = seededRng;";
    expect(await ruleIds('apps/worker/src/app.ts', code)).toEqual(['no-restricted-imports']);
    expect(await ruleIds('apps/worker/src/handlers/sync.ts', code)).toEqual([
      'no-restricted-imports',
    ]);
    expect(await ruleIds('apps/web/src/lib/sync/client.ts', code)).toEqual([
      'no-restricted-imports',
    ]);
    expect(await ruleIds('packages/engine/src/index.ts', code)).toEqual(['no-restricted-imports']);
    expect(await ruleIds('packages/engine/test/unit/round.test.ts', code)).toEqual([]);
    expect(await ruleIds('apps/worker/test/routes.test.ts', code)).toEqual([]);
  });

  it('finds the test kit behind a relative path and import() too', async () => {
    for (const [path, up] of [
      ['packages/engine/src/index.ts', '../..'],
      ['packages/engine/src/money/round.ts', '../../..'],
      ['packages/db/src/rows.ts', '../..'],
      ['apps/web/src/lib/x.ts', '../../../../packages'],
      ['apps/web/src/lib/ports/clock.ts', '../../../../../packages'],
      ['apps/web/src/lib/ports/rng.ts', '../../../../../packages'],
      ['apps/worker/src/app.ts', '../../../packages'],
      ['apps/worker/src/handlers/sync.ts', '../../../../packages'],
    ] as const) {
      for (const from of [`${up}/testkit/src/index`, `${up}/testkit`, '@pitchkin/testkit/arb'])
        expect(await ruleIds(path, `export { a } from '${from}';`), `${path}: ${from}`).toEqual([
          'no-restricted-imports',
        ]);
      for (const call of [
        "import('@pitchkin/testkit')",
        `import('${up}/testkit/src/index')`,
        'import(`@pitchkin/testkit`)',
      ])
        expect(
          await ruleIds(path, `export const load = () => ${call};`),
          `${path}: ${call}`,
        ).toEqual(['no-restricted-syntax']);
    }
    expect(
      await ruleIds(
        'packages/engine/test/x.test.ts',
        "export const x = import('@pitchkin/testkit');",
      ),
    ).toEqual([]);
    for (const path of ['apps/web/src/lib/x.ts', 'packages/engine/src/index.ts'])
      expect(await ruleIds(path, "export const load = () => import('./page');"), path).toEqual([]);
  });

  it('keeps Node modules behind import() out of the engine and db sources (spec 7.11)', async () => {
    for (const path of [
      'packages/engine/src/fold/fold.ts',
      'packages/engine/src/money/round.ts',
      'packages/db/src/rows.ts',
    ]) {
      for (const name of ['node:fs', 'node:fs/promises', 'fs', 'fs/promises'])
        expect(await ruleIds(path, `export const x = import('${name}');`), name).toEqual([
          'no-restricted-syntax',
        ]);
      expect(await ruleIds(path, 'export const x = import(`node:fs`);'), path).toEqual([
        'no-restricted-syntax',
      ]);
      expect(await ruleIds(path, "export const x = import('./process');"), path).toEqual([]);
    }
  });

  it('refuses static methods that the oldest phones lack, which compat does not see', async () => {
    const calls = [
      "URL.canParse('/')",
      "URL.parse('/')",
      'AbortSignal.any([])',
      'Response.json(1)',
    ];
    for (const path of ['lib/x.ts', 'routes/+page.ts', 'lib/ports/clock.ts', 'lib/ports/rng.ts'])
      for (const call of calls)
        expect(
          await ruleIds(`apps/web/src/${path}`, `export const x = ${call};`),
          `${path}: ${call}`,
        ).toEqual(['no-restricted-properties']);
    expect(await ruleIds('scripts/x.mjs', "export const x = URL.canParse('/');")).toEqual([]);
    expect(
      await ruleIds('apps/web/src/lib/x.ts', "export const x = Date.now() + new URL('/').port;"),
    ).toEqual(['no-restricted-properties']);
  });

  it('keeps SvelteKit in the routes, the client hook and the service worker', async () => {
    const codes = ['$app/state', '$app/navigation', '$app/env/public', '$service-worker'].flatMap(
      (name) => [
        [`export { x } from '${name}';`, 'no-restricted-imports'],
        [`export const x = import('${name}');`, 'no-restricted-syntax'],
      ],
    );
    for (const [code = '', rule] of codes) {
      for (const path of ['lib/ui/Button.svelte', 'lib/x.svelte.ts', 'lib/ports/clock.ts', 'x.ts'])
        expect(await ruleIds(`apps/web/src/${path}`, code), `${path}: ${code}`).toEqual([rule]);
      for (const path of ['routes/+page.svelte', 'hooks.client.ts', 'service-worker.ts'])
        expect(await ruleIds(`apps/web/src/${path}`, code), `${path}: ${code}`).toEqual([]);
    }
    for (const path of ['lib/x.ts', 'routes/+page.ts', 'hooks.client.ts', 'service-worker-kill.ts'])
      expect(
        await ruleIds(`apps/web/src/${path}`, "export { a } from '@pitchkin/testkit';"),
        path,
      ).toEqual(['no-restricted-imports']);
    expect(await ruleIds('apps/web/src/lib/x.ts', "export { x } from './$app/x';")).toEqual([]);
  });

  it('holds Svelte files to every rule, with types', async () => {
    // The text stands in for a file of the app, because typed linting needs one that a tsconfig includes.
    const lint = async (code: string): Promise<(string | null)[]> => {
      const [result] = await eslint.lintText(code, {
        filePath: 'apps/web/src/routes/+page.svelte',
      });
      return result?.messages.map((message) => message.ruleId ?? message.message) ?? [];
    };
    const script = (code: string): string => `<script lang="ts">\n  ${code}\n</script>\n`;
    expect(await lint(`${script("const name: string = 'a';")}<p>{name}</p>\n`)).toEqual([]);
    expect(await lint(`${script("const name = 'a';")}{@html name}\n`)).toEqual([
      'svelte/no-at-html-tags',
    ]);
    expect(await lint('<p style="color: red">a</p>\n')).toEqual(['svelte/no-inline-styles']);
    expect(await lint(`${script('const at = Date.now();')}<p>{at}</p>\n`)).toEqual([
      'no-restricted-properties',
    ]);
    expect(await lint(script("console.log('a');"))).toEqual(['no-console']);
    expect(await lint(script('const send = async (): Promise<void> => {};\n  send();'))).toEqual([
      '@typescript-eslint/no-floating-promises',
    ]);
    expect(await lint(script('export const pick = new EyeDropper();'))).toContain('compat/compat');
    // The app is always served from the root, so an address needs no resolve() around it.
    expect(
      await lint(
        `${script("import { goto } from '$app/navigation';\n  void goto('/you');")}<a href="/privacy">a</a>\n`,
      ),
    ).toEqual([]);
  }, 60_000);

  it('leaves the builds of the app alone', async () => {
    for (const folder of ['build', 'build-e2e', 'build-e2e-b', 'build-e2e-kill'])
      expect(await eslint.isPathIgnored(`apps/web/${folder}/x.js`), folder).toBe(true);
  });
});
