// The L0 lint rules of spec 12.2. Pitchkin's own rules use no-restricted-syntax,
// no-restricted-properties, no-restricted-globals and no-restricted-imports, scoped by path, and one
// rule of its own for SQL. ESLint keeps the last matching value of a rule, so each narrower block
// repeats the families it keeps.
import { builtinModules } from 'node:module';
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import compat from 'eslint-plugin-compat';
import svelte from 'eslint-plugin-svelte';
import tseslint from 'typescript-eslint';
import { noJoinedSql } from './scripts/lib/no-joined-sql.mjs';

const SOURCE = '**/*.{js,mjs,cjs,ts,mts,cts,svelte}';

const CLOCK_MESSAGE = 'Read the time through the Clock port.';
const RANDOM_MESSAGE = 'Draw randomness through the Rng port.';

/** The wall clock, read only through the Clock port (spec 12.1), also behind globalThis. */
const CLOCK = [
  { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: CLOCK_MESSAGE },
  { selector: "CallExpression[callee.name='Date']", message: CLOCK_MESSAGE },
  {
    selector: "NewExpression[callee.property.name='Date'][arguments.length=0]",
    message: CLOCK_MESSAGE,
  },
  { selector: "CallExpression[callee.property.name='Date']", message: CLOCK_MESSAGE },
  {
    selector: "MemberExpression[object.property.name=/^(Date|performance)$/][property.name='now']",
    message: CLOCK_MESSAGE,
  },
];

/** Randomness behind globalThis; RANDOM_PROPERTIES holds the plain calls (spec 12.1). */
const RANDOM = [
  {
    selector:
      "MemberExpression[object.property.name='crypto'][property.name=/^(getRandomValues|randomUUID)$/]",
    message: RANDOM_MESSAGE,
  },
  {
    selector: "MemberExpression[object.property.name='Math'][property.name='random']",
    message: RANDOM_MESSAGE,
  },
];

/** Cloudflare's test harness cannot load import() inside handlers (spec 12.2, T10). */
const WORKER = [
  {
    selector: 'ImportExpression',
    message: 'No dynamic import() in the Worker; use a memoized function over static imports.',
  },
];

const CLOUDFLARE_MESSAGE = 'Cloudflare types belong in the adapters under apps/worker/src/ports/.';

/** Cloudflare's ambient types stay in the adapters under ports/ (spec 10.1). */
const CLOUDFLARE_TYPES = [
  {
    selector:
      'TSTypeReference[typeName.name=/^(D1Database|D1PreparedStatement|D1Result|D1ExecResult|ExecutionContext|ScheduledController|ScheduledEvent|Ai|Fetcher|R2Bucket|KVNamespace|DurableObjectNamespace|Env)$/]',
    message: CLOUDFLARE_MESSAGE,
  },
  { selector: "TSQualifiedName[left.name='Cloudflare']", message: CLOUDFLARE_MESSAGE },
  // "interface E extends Cloudflare.Env" names the type this way.
  { selector: "MemberExpression[object.name='Cloudflare']", message: CLOUDFLARE_MESSAGE },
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
    selector: 'Literal[raw=/^[\\d_]*\\.\\d/]',
    message: 'Money is integer minor units: no non-integer literal.',
  },
  {
    selector: 'Literal[raw=/^\\d[\\d_]*(\\.[\\d_]*)?e-/i]',
    message: 'Money is integer minor units: no non-integer literal.',
  },
  {
    // A quotient of two BigInts is whole; a plain number in a division makes it a fraction.
    selector:
      ":matches(BinaryExpression[operator='/'], AssignmentExpression[operator='/=']):has(> Literal[raw=/^[\\d.][^n]*$/])",
    message: 'Money is integer minor units: divide BigInts, not numbers.',
  },
  {
    selector: "UnaryExpression[operator='+']",
    message: 'Money is integer minor units: no + that turns a text into a number.',
  },
];

/** Properties that read the clock (spec 12.1). */
const CLOCK_PROPERTIES = [
  { object: 'Date', property: 'now', message: CLOCK_MESSAGE },
  { object: 'performance', property: 'now', message: CLOCK_MESSAGE },
];

/** Properties that draw randomness (spec 12.1). */
const RANDOM_PROPERTIES = [
  { object: 'Math', property: 'random', message: RANDOM_MESSAGE },
  { object: 'crypto', property: 'getRandomValues', message: RANDOM_MESSAGE },
  { object: 'crypto', property: 'randomUUID', message: RANDOM_MESSAGE },
];
const CLOCK_AND_RANDOM_PROPERTIES = [...CLOCK_PROPERTIES, ...RANDOM_PROPERTIES];

/** Static methods that came after iOS 16.4 (the support floor), which eslint-plugin-compat lets pass. */
const LATER_PROPERTIES = [
  { object: 'URL', property: 'canParse', message: 'iOS 16.4 lacks it: use new URL() in a try.' },
  { object: 'URL', property: 'parse', message: 'iOS 16.4 lacks it: use new URL() in a try.' },
  { object: 'Response', property: 'json', message: 'iOS 16.4 lacks it: use new Response().' },
  { object: 'AbortSignal', property: 'any', message: 'iOS 16.4 lacks it: abort one controller.' },
];

/** Cloudflare modules stay out of handlers, auth, push, jobs, write and sync (spec 10.1). */
const CLOUDFLARE_IMPORTS = {
  patterns: [
    {
      group: ['cloudflare:*', '@cloudflare/*'],
      message: 'Cloudflare modules belong in the adapters under apps/worker/src/ports/.',
    },
  ],
};

/** The test kit is test-only: shipped code never imports it (spec 12.11). */
const TESTKIT = {
  group: ['@pitchkin/testkit', '@pitchkin/testkit/*', '**/testkit', '**/testkit/**'],
  message: 'The test kit is test-only; shipped code never imports it (spec 12.11).',
};

/**
 * Selectors for import() of a module whose name matches, which no-restricted-imports does not see.
 * The name may be a string or a template without values.
 *
 * @param {string} pattern A regular expression without slashes.
 * @param {string} message What to say.
 */
const importCalls = (pattern, message) => [
  { selector: `ImportExpression[source.value=/${pattern}/]`, message },
  {
    selector: `ImportExpression > TemplateLiteral > TemplateElement[value.raw=/${pattern}/]`,
    message,
  },
];

/** The test kit behind import(), by its package name or by a path. */
const TESTKIT_CALLS = importCalls('(^|\\W)testkit(\\W|$)', TESTKIT.message);

const APP_MESSAGE =
  'Only routes, hooks.client.ts and the service worker use SvelteKit; components get what they need as props.';

/** SvelteKit's own modules stay out of the components, which tests run without it. */
const APP_MODULES = { regex: '^\\$(?:app/|service-worker)', message: APP_MESSAGE };

/** Playwright's own test, also as its default export, which would run without the guard of e2e/fixtures.ts. */
const PLAYWRIGHT_TEST = ['@playwright/test', 'playwright/test'].map((name) => ({
  name,
  importNames: ['test', 'default'],
  message:
    'Import test from fixtures.ts: it refuses and records what leaves this machine (spec 12.1).',
}));

const OWN_PROXY_MESSAGE =
  'fixtures.ts sets the proxy, which records what leaves this machine (spec 12.1).';

/** The same test behind import(); a selector cannot hold a slash, so a dot stands for it. */
const PLAYWRIGHT_TEST_CALLS = importCalls(
  '^@?playwright.test$',
  'Import test from fixtures.ts: it refuses and records what leaves this machine (spec 12.1).',
);

/** A context or a browser with a proxy of its own would go around the one that records (spec 12.1). */
const OWN_PROXY = ['Property[key', 'MemberExpression[property'].flatMap((start) =>
  ['name', 'value'].map((part) => ({
    selector: `${start}.${part}='proxy']`,
    message: OWN_PROXY_MESSAGE,
  })),
);
/** Chromium's options for a proxy, such as --no-proxy-server. */
const PROXY_ARGS = ['Literal[value', 'TemplateElement[value.raw'].map((start) => ({
  selector: `${start}=/^--(no-)?proxy-/]`,
  message: OWN_PROXY_MESSAGE,
}));
const GUARDED = [...OWN_PROXY, ...PROXY_ARGS, ...PLAYWRIGHT_TEST_CALLS];

/** The same modules behind import(). */
const APP_CALLS = importCalls('^\\$(app\\W|service-worker)', APP_MESSAGE);

/**
 * Node built-ins by their whole names, which the engine and the db package never use: they run on
 * phones and in the Worker (spec 7.11). A file of the same name, such as ./process, is not one.
 */
const NODE_MODULES = {
  regex: `^(?:node:.+|${builtinModules.join('|')})$`,
  message: 'The engine runs on phones and in the Worker: no Node APIs (spec 7.11).',
};

/** The same built-ins behind import(); a selector cannot hold a slash, so a dot stands for it. */
const NODE_CALLS = importCalls(NODE_MODULES.regex.replaceAll('/', '.'), NODE_MODULES.message);

/** Node and browser globals the engine and the db package never use (spec 7.11). */
const PORTABLE_GLOBALS = [
  'process',
  'Buffer',
  'global',
  'require',
  'module',
  '__dirname',
  '__filename',
  'setImmediate',
  'window',
  'document',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'indexedDB',
].map((name) => ({
  name,
  message: 'The engine runs on phones and in the Worker: no Node or DOM APIs (spec 7.11).',
}));

export default defineConfig([
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    'apps/web/build/',
    'apps/web/build-e2e/',
    'apps/web/build-e2e-*/',
    'apps/web/.svelte-kit/',
    'coverage/',
    '**/test-results/',
    'playwright-report/',
    'blob-report/',
    '.wrangler/',
    'docs/',
    'scratch/',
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
      'no-restricted-syntax': ['error', ...CLOCK, ...RANDOM],
    },
  },
  svelte.configs.recommended,
  {
    files: ['**/*.svelte', '**/*.svelte.ts'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
    rules: {
      'svelte/no-at-html-tags': 'error',
      'svelte/no-inline-styles': 'error',
      // resolve() adds the folder an app is served from, and this one is always served from the root.
      'svelte/no-navigation-without-resolve': 'off',
    },
  },
  {
    files: ['packages/**/*.ts', 'apps/**/*.{ts,svelte}', 'e2e/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.svelte'],
      },
    },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  {
    files: [`packages/${SOURCE}`, `apps/worker/${SOURCE}`],
    plugins: { pitchkin: { rules: { 'no-joined-sql': noJoinedSql } } },
    rules: { 'pitchkin/no-joined-sql': 'error' },
  },
  {
    files: [`packages/engine/src/${SOURCE}`, `packages/db/src/${SOURCE}`],
    rules: {
      'no-restricted-globals': ['error', ...PORTABLE_GLOBALS],
      'no-restricted-imports': ['error', { patterns: [NODE_MODULES, TESTKIT] }],
      'no-restricted-syntax': ['error', ...CLOCK, ...RANDOM, ...TESTKIT_CALLS, ...NODE_CALLS],
    },
  },
  {
    files: [`apps/worker/${SOURCE}`],
    rules: { 'no-restricted-syntax': ['error', ...CLOCK, ...RANDOM, ...WORKER] },
  },
  {
    files: [`apps/*/src/${SOURCE}`],
    rules: { 'no-restricted-imports': ['error', { patterns: [TESTKIT] }] },
  },
  {
    // The Worker refuses every import() already.
    files: [`apps/web/src/${SOURCE}`],
    ...compat.configs['flat/recommended'],
    rules: {
      'compat/compat': 'error',
      'no-restricted-properties': ['error', ...CLOCK_AND_RANDOM_PROPERTIES, ...LATER_PROPERTIES],
      'no-restricted-imports': ['error', { patterns: [TESTKIT, APP_MODULES] }],
      'no-restricted-syntax': ['error', ...CLOCK, ...RANDOM, ...TESTKIT_CALLS, ...APP_CALLS],
    },
  },
  {
    files: ['routes/**', 'hooks.client.ts', 'service-worker*.ts'].map(
      (path) => `apps/web/src/${path}`,
    ),
    rules: {
      'no-restricted-imports': ['error', { patterns: [TESTKIT] }],
      'no-restricted-syntax': ['error', ...CLOCK, ...RANDOM, ...TESTKIT_CALLS],
    },
  },
  {
    files: [
      `apps/worker/src/handlers/${SOURCE}`,
      `apps/worker/src/auth/${SOURCE}`,
      `apps/worker/src/push/${SOURCE}`,
      `apps/worker/src/jobs/${SOURCE}`,
      `apps/worker/src/write/${SOURCE}`,
      `apps/worker/src/sync/${SOURCE}`,
    ],
    rules: {
      'no-restricted-syntax': ['error', ...CLOCK, ...RANDOM, ...WORKER, ...CLOUDFLARE_TYPES],
      'no-restricted-imports': ['error', { patterns: [...CLOUDFLARE_IMPORTS.patterns, TESTKIT] }],
    },
  },
  {
    files: [`packages/engine/src/money/${SOURCE}`],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...CLOCK,
        ...RANDOM,
        ...MONEY,
        ...TESTKIT_CALLS,
        ...NODE_CALLS,
      ],
    },
  },
  // Each adapter may do its own work only: the clock reads the time, the rng draws randomness.
  {
    files: ['apps/worker/src/ports/clock*.ts'],
    rules: {
      'no-restricted-properties': ['error', ...RANDOM_PROPERTIES],
      'no-restricted-syntax': ['error', ...RANDOM, ...WORKER],
    },
  },
  {
    files: ['apps/worker/src/ports/rng*.ts'],
    rules: {
      'no-restricted-properties': ['error', ...CLOCK_PROPERTIES],
      'no-restricted-syntax': ['error', ...CLOCK, ...WORKER],
    },
  },
  {
    files: ['apps/web/src/**/ports/clock*.ts'],
    rules: {
      'no-restricted-properties': ['error', ...RANDOM_PROPERTIES, ...LATER_PROPERTIES],
      'no-restricted-syntax': ['error', ...RANDOM, ...TESTKIT_CALLS, ...APP_CALLS],
    },
  },
  {
    files: ['apps/web/src/**/ports/rng*.ts'],
    rules: {
      'no-restricted-properties': ['error', ...CLOCK_PROPERTIES, ...LATER_PROPERTIES],
      'no-restricted-syntax': ['error', ...CLOCK, ...TESTKIT_CALLS, ...APP_CALLS],
    },
  },
  {
    // Playwright takes a spec with any of these endings.
    files: ['e2e/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    ignores: ['e2e/fixtures.ts', 'e2e/playwright.config.ts', 'e2e/policy.config.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: PLAYWRIGHT_TEST }],
      'no-restricted-properties': ['error', ...CLOCK_AND_RANDOM_PROPERTIES],
      'no-restricted-syntax': ['error', ...CLOCK, ...RANDOM, ...GUARDED],
    },
  },
  {
    files: ['e2e/ports/clock.ts'],
    rules: {
      'no-restricted-properties': ['error', ...RANDOM_PROPERTIES],
      'no-restricted-syntax': ['error', ...RANDOM, ...GUARDED],
    },
  },
  {
    files: ['e2e/ports/rng.ts'],
    rules: {
      'no-restricted-properties': ['error', ...CLOCK_PROPERTIES],
      'no-restricted-syntax': ['error', ...CLOCK, ...GUARDED],
    },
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
