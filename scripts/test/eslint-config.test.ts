import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint();
const RESTRICTIONS = [
  'no-console',
  'no-restricted-imports',
  'no-restricted-properties',
  'no-restricted-syntax',
];

/** Lints code as if it lived at `path`, using only the restriction rules the real config sets there. */
async function ruleIds(path: string, code: string): Promise<string[]> {
  const config = (await eslint.calculateConfigForFile(path)) as {
    rules?: Record<string, Linter.RuleEntry>;
  };
  const rules: Linter.RulesRecord = {};
  for (const name of RESTRICTIONS) {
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
    expect(await ruleIds('apps/worker/src/handlers/sync.ts', code)).toEqual([
      'no-restricted-imports',
      'no-restricted-syntax',
    ]);
    expect(await ruleIds('apps/worker/src/ports/db.ts', code)).toEqual([]);
  });

  it('flags SQL built by joining arrays (T4)', async () => {
    const joined =
      "export const sql = (ids: string[]) => `SELECT id FROM seats WHERE id IN (${ids.map(() => '?').join(',')})`;";
    const bound =
      "export const sql = 'SELECT id FROM seats WHERE id IN (SELECT value FROM json_each(?))';";
    expect(await ruleIds('apps/worker/src/handlers/seats.ts', joined)).toEqual([
      'no-restricted-syntax',
    ]);
    expect(await ruleIds('apps/worker/src/handlers/seats.ts', bound)).toEqual([]);
  });

  it('turns on no-floating-promises with type information (S8)', async () => {
    const config = (await eslint.calculateConfigForFile('apps/worker/src/handlers/sync.ts')) as {
      rules?: Record<string, unknown>;
      languageOptions?: { parserOptions?: { projectService?: unknown } };
    };
    const entry = config.rules?.['@typescript-eslint/no-floating-promises'];
    expect([2, 'error']).toContain(Array.isArray(entry) ? entry[0] : entry);
    expect(config.languageOptions?.parserOptions?.projectService).toBe(true);
  });
});
