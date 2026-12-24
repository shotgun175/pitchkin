import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { i18nProblems, sourceProblems } from '../i18n-lint.mjs';

const KEYS = new Set(['a.b', 'a.c', 'a.d']);
const check = (source: string, path = 'x.svelte') => sourceProblems(path, source, KEYS);
const script = (code: string): string => `<script lang="ts">\n${code}\n</script>\n`;

describe('the words of a component', () => {
  it.each<[string, string, number, string]>([
    ['a text', '<p>\n  Hello\n</p>', 1, 'Hello'],
    ['a text in another alphabet', '<p>\u{434}\u{430}</p>', 1, '\u{434}\u{430}'],
    ['a text behind a value', '<p>{n} people</p>', 1, 'people'],
    ['a text in a block', '{#if a}\n<p>1</p>\n{:else}\n<p>None</p>\n{/if}', 4, 'None'],
    ['a text in a component', '<Card>Hello</Card>', 1, 'Hello'],
    ['a text in the head', '<svelte:head><title>Groups</title></svelte:head>', 1, 'Groups'],
    ['the name with more', '<p>Pitchkin is here</p>', 1, 'Pitchkin is here'],
    ['a text in braces', "<p>{'Hello'}</p>", 1, 'Hello'],
    ['a choice of texts', "<p>{a ? 'Yes' : t('a.b')}</p>", 1, 'Yes'],
    ['a text when there is none', "<p>{a ?? 'None'}</p>", 1, 'None'],
    ['a text that is put together', '<p>{`${n} people`}</p>', 1, 'people'],
    ['a joined text', "<p>{n + ' people'}</p>", 1, 'people'],
    ...['aria-label', 'title', 'placeholder', 'alt'].flatMap(
      (name): [string, string, number, string][] => [
        [`a written ${name}`, `<img\n  ${name}="Close" />`, 2, name],
        [`a written ${name} without quotes`, `<img ${name}=Close />`, 1, name],
        [`a ${name} in braces`, `<img ${name}={'Close'} />`, 1, name],
        [`a ${name} that is put together`, `<img ${name}="Close {a}" />`, 1, name],
        [`a ${name} of a component`, `<Card ${name}="Close" />`, 1, name],
      ],
    ),
  ])('may not be %s', (_, source, line, word) => {
    const { problems } = check(source);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`^x\\.svelte:${line}: `));
    expect(problems[0]).toContain(word);
  });

  it.each<[string, string]>([
    ['a translation', "<p>{t('a.b')}</p>"],
    ['a translation with a part', '<p><Msg key="a.b" args={{ n: 1 }} /></p>'],
    ['the name of the app', '<h1>\n  Pitchkin\n</h1>'],
    ['signs and digits', '<p>1 + 2 = &nbsp;\u{2026} &amp; {n}</p>'],
    ['a value', "<p>{name}</p><p>{names['a']}</p><p>{show('x')}</p>"],
    ['a condition', "{#if a === 'open'}1{/if}<p>{a === 'open' ? 1 : 2}</p>"],
    [
      'a comment, a style and code',
      `${script("const a = 'x';")}<!-- Hello --><style>p{top:0}</style>`,
    ],
    ['another attribute', '<input type="text" name="email" autocomplete="email" />'],
    ...['aria-label', 'title', 'placeholder', 'alt'].map((name): [string, string] => [
      `a translated ${name}`,
      `<img ${name}={t('a.b')} />`,
    ]),
    ['an empty alt', '<img alt="" />'],
    ['a placeholder of digits', '<input placeholder="0.00" />'],
  ])('may be %s', (_, source) => {
    expect(check(source).problems).toEqual([]);
  });
});

describe('the keys', () => {
  it.each<[string, string, string]>([
    ['t', "<p>{t('a.x')}</p>", 'a.x'],
    ['t with a choice', "<p>{t(a ? 'a.b' : 'a.x')}</p>", 'a.x'],
    ['Msg', '<Msg key="a.x" />', 'a.x'],
    ['Msg in braces', "<Msg key={a ? 'a.x' : 'a.b'} />", 'a.x'],
  ])('that %s uses must be there', (_, source, key) => {
    expect(check(source).problems).toEqual([`x.svelte:1: there is no text with the key ${key}`]);
    expect(check(source.replaceAll('a.x', 'a.c')).problems).toEqual([]);
  });

  it('that a TypeScript file uses must be there', () => {
    expect(check("\nt('a.x');", 'x.ts').problems).toEqual([
      'x.ts:2: there is no text with the key a.x',
    ]);
  });

  it('count as used in any text that is the whole key', () => {
    const source = "const m = { one: 'a.b', two: `a.c` }; const n = 'a.d.e'; // 'a.d'";
    expect([...check(source, 'x.ts').used].sort()).toEqual(['a.b', 'a.c']);
    expect([...check('<Msg key="a.d" /><p>a.b</p>').used]).toEqual(['a.d']);
  });
});

describe('numbers', () => {
  it.each([
    'new Intl.NumberFormat("en")',
    'globalThis.Intl["NumberFormat"]("en")',
    'const { NumberFormat } = Intl',
    'const { NumberFormat: Format } = Intl',
  ])('are not written with %s', (code) => {
    expect(check(code, 'apps/web/src/lib/x.ts').problems).toEqual([
      expect.stringMatching(/^apps\/web\/src\/lib\/x\.ts:1: .*intl\.ts/),
    ]);
    expect(check(script(code)).problems).toHaveLength(1);
    expect(check(code, 'apps/web/src/lib/i18n/intl.ts').problems).toEqual([]);
  });

  it('leave a comment and the other formats alone', () => {
    expect(check('// Intl.NumberFormat\nnew Intl.DateTimeFormat("en")', 'x.ts').problems).toEqual(
      [],
    );
  });
});

describe('the numbers and the dates', () => {
  it.each([
    "formatMoney(1n, 'USD', i18n.locale)",
    "formatDay('2026-03-08', i18n.locale)",
    'formatWhen(at, now, i18n.locale)',
    'formatCount(n, i18n?.locale)',
    "formatCount(n, i18n['locale'])",
    "formatCount(n, a ? i18n.locale : 'en')",
    'intl.formatCount(n, i18n.locale)',
  ])('go by the region of the phone, not as in %s', (code) => {
    expect(check(`<p>{${code}}</p>`).problems).toEqual([
      expect.stringMatching(/^x\.svelte:1: .*i18n\.region/),
    ]);
    expect(check(`\nconst a = ${code};`, 'x.ts').problems).toHaveLength(1);
    expect(check(`<p>{${code.replace(/i18n.*locale'?\]?/, 'i18n.region')}}</p>`).problems).toEqual(
      [],
    );
  });

  it('leave other uses of the language alone', () => {
    expect(check(script("const a = i18n.locale === 'en'; show(i18n.locale);")).problems).toEqual(
      [],
    );
  });
});

it('names a file that cannot be read', () => {
  expect(check('<p>', 'x.svelte').problems).toEqual([
    expect.stringMatching(/^x\.svelte:1: cannot be read/),
  ]);
});

describe('the whole app', () => {
  let app = '';
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    writeFileSync(join(app, path), text);
  };
  const messages = (entries: Record<string, unknown>, name = 'en'): void =>
    write(`src/lib/i18n/messages/${name}.json`, JSON.stringify(entries));
  const text = (message: string, note = 'Stands on the button.') => ({ message, note });
  beforeEach(() => {
    app = mkdtempSync(join(tmpdir(), 'pitchkin i18n '));
    messages({ 'a.b': text('Hi') });
    write('src/routes/+page.svelte', "<p>{t('a.b')}</p>");
  });
  afterEach(() => {
    rmSync(app, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it('passes with every key used and explained', () => {
    messages({ 'a.b': text('Hallo') }, 'de');
    expect(i18nProblems(app)).toEqual({ problems: [], keys: 1, languages: 2 });
  });

  it('has no key that nothing uses', () => {
    messages({ 'a.b': text('Hi'), 'a.c': text('Bye') });
    expect(i18nProblems(app).problems).toEqual([
      'apps/web/src/lib/i18n/messages/en.json: nothing uses a.c',
    ]);
  });

  it.each<[string, unknown, string]>([
    ['no note', { message: 'Hi' }, 'note'],
    ['a short note', text('Hi', 'a button'), 'note'],
    ['a dash', text('Hi \u{2014} you'), 'dash'],
    ['a short dash', text('1\u{2013}2'), 'dash'],
    ['a message that cannot be read', text('Hi {'), 'cannot be read'],
  ])('refuses %s', (_, entry, word) => {
    messages({ 'a.b': entry });
    const { problems } = i18nProblems(app);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('en.json: a.b');
    expect(problems[0]).toContain(word);
  });

  it('names the file and the line of a word that is written out', () => {
    write('src/lib/ui/Card.svelte', '<p>1</p>\n<p>Hello</p>');
    expect(i18nProblems(app).problems).toEqual([
      expect.stringMatching(/^apps\/web\/src\/lib\/ui\/Card\.svelte:2: .*Hello/),
    ]);
  });

  it('prints how many keys and languages the app has', () => {
    const run = spawnSync(process.execPath, ['scripts/i18n-lint.mjs'], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.stdout).toMatch(/^i18n: ok \([1-9]\d* keys?, 1 language\)\n$/);
    expect(run.status).toBe(0);
  });
});
