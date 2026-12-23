// The L0 lint rules of spec 12.2. Pitchkin's own rules use no-restricted-syntax,
// no-restricted-properties and no-restricted-imports, scoped by path. ESLint keeps the
// last matching value of a rule, so each narrower block repeats the families it keeps.
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

const SOURCE = '**/*.{js,mjs,cjs,ts,mts,cts}';

/** The wall clock, read only through the Clock port (spec 12.1). */
const CLOCK = [
  {
    selector: "NewExpression[callee.name='Date'][arguments.length=0]",
    message: 'Read the time through the Clock port (spec 12.1).',
  },
  {
    selector: "CallExpression[callee.name='Date']",
    message: 'Read the time through the Clock port (spec 12.1).',
  },
];

/** IN lists bind one JSON array through json_each, never a joined list (spec 12.2, T4). */
const SQL = [
  {
    selector:
      "TemplateLiteral[quasis.0.value.raw=/^\\s*(SELECT|INSERT|UPDATE|DELETE|WITH)\\b/i] CallExpression[callee.property.name='join']",
    message:
      'Do not build SQL by joining arrays; bind one JSON array and read it with json_each (spec 12.2, T4).',
  },
];

/** Cloudflare's test harness cannot load import() inside handlers (spec 12.2, T10). */
const WORKER = [
  {
    selector: 'ImportExpression',
    message:
      'No dynamic import() in the Worker; use a memoized function over static imports (spec 12.2, T10).',
  },
];

/** Cloudflare's ambient types stay in the adapters under ports/ (spec 10.1). */
const CLOUDFLARE_TYPES = [
  {
    selector:
      'TSTypeReference[typeName.name=/^(D1Database|D1PreparedStatement|D1Result|D1ExecResult|ExecutionContext|ScheduledController|ScheduledEvent|Ai|Fetcher|R2Bucket|KVNamespace|DurableObjectNamespace|Env)$/]',
    message: 'Cloudflare types belong in the adapters under apps/worker/src/ports/ (spec 10.1).',
  },
];

/** Money is integer minor units (spec 12.2, 15.3.20). */
const MONEY = [
  {
    selector: "CallExpression[callee.name='parseFloat']",
    message: 'Money is integer minor units: no parseFloat.',
  },
  {
    selector: "MemberExpression[object.name='Number'][property.name='parseFloat']",
    message: 'Money is integer minor units: no Number.parseFloat.',
  },
  {
    selector: "CallExpression[callee.property.name='toFixed']",
    message: 'Money is integer minor units: no toFixed.',
  },
  {
    selector: "CallExpression[callee.name='Number']",
    message: 'Money is integer minor units: no Number().',
  },
  {
    selector: 'Literal[raw=/^\\d*\\.\\d/]',
    message: 'Money is integer minor units: no non-integer literal.',
  },
  {
    selector: 'Literal[raw=/^\\d+(\\.\\d*)?e-/i]',
    message: 'Money is integer minor units: no non-integer literal.',
  },
];

/** Properties that read the clock or draw randomness (spec 12.1). */
const CLOCK_AND_RANDOM_PROPERTIES = [
  { object: 'Date', property: 'now', message: 'Read the time through the Clock port (spec 12.1).' },
  {
    object: 'Math',
    property: 'random',
    message: 'Draw randomness through the Rng port (spec 12.1).',
  },
  {
    object: 'crypto',
    property: 'getRandomValues',
    message: 'Draw randomness through the Rng port (spec 12.1).',
  },
  {
    object: 'crypto',
    property: 'randomUUID',
    message: 'Draw randomness through the Rng port (spec 12.1).',
  },
];

/** Cloudflare modules stay out of handlers, auth, push and jobs (spec 10.1). */
const CLOUDFLARE_IMPORTS = {
  patterns: [
    {
      group: ['cloudflare:*', '@cloudflare/*'],
      message:
        'Cloudflare modules belong in the adapters under apps/worker/src/ports/ (spec 10.1).',
    },
  ],
};

export default defineConfig([
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    'apps/web/build/',
    'apps/web/.svelte-kit/',
    'coverage/',
    '**/test-results/',
    'playwright-report/',
    'blob-report/',
    '.wrangler/',
    'docs/',
    '.claude/',
    '.superpowers/',
  ]),
  {
    files: [SOURCE],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    rules: {
      // TypeScript checks names, including the checkJs scripts.
      'no-undef': 'off',
      'no-console': 'error',
      'no-restricted-properties': ['error', ...CLOCK_AND_RANDOM_PROPERTIES],
      'no-restricted-syntax': ['error', ...CLOCK],
    },
  },
  {
    files: ['packages/**/*.ts', 'apps/**/*.ts', 'e2e/**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  {
    files: [`packages/${SOURCE}`],
    rules: { 'no-restricted-syntax': ['error', ...CLOCK, ...SQL] },
  },
  {
    files: [`apps/worker/${SOURCE}`],
    rules: { 'no-restricted-syntax': ['error', ...CLOCK, ...SQL, ...WORKER] },
  },
  {
    files: [
      `apps/worker/src/handlers/${SOURCE}`,
      `apps/worker/src/auth/${SOURCE}`,
      `apps/worker/src/push/${SOURCE}`,
      `apps/worker/src/jobs/${SOURCE}`,
    ],
    rules: {
      'no-restricted-syntax': ['error', ...CLOCK, ...SQL, ...WORKER, ...CLOUDFLARE_TYPES],
      'no-restricted-imports': ['error', CLOUDFLARE_IMPORTS],
    },
  },
  {
    files: [`packages/engine/src/money/${SOURCE}`],
    rules: { 'no-restricted-syntax': ['error', ...CLOCK, ...SQL, ...MONEY] },
  },
  {
    files: ['apps/worker/src/ports/clock*.ts', 'apps/worker/src/ports/rng*.ts'],
    rules: {
      'no-restricted-properties': 'off',
      'no-restricted-syntax': ['error', ...SQL, ...WORKER],
    },
  },
  {
    files: ['apps/web/src/**/ports/clock*.ts', 'apps/web/src/**/ports/rng*.ts'],
    rules: { 'no-restricted-properties': 'off', 'no-restricted-syntax': 'off' },
  },
  {
    files: ['apps/worker/src/ports/logger*.ts', 'apps/web/src/**/ports/logger*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    // Command-line scripts print, read today's date and are not product code.
    files: ['scripts/*.mjs', 'scripts/lib/*.mjs'],
    rules: {
      'no-console': 'off',
      'no-restricted-properties': 'off',
      'no-restricted-syntax': 'off',
    },
  },
]);
