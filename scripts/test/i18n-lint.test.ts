import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LANGUAGES, MADE_UP } from '../../apps/web/test/node/i18n/languages.ts';
import { i18nProblems, sourceProblems } from '../i18n-lint.mjs';

/** Texts by key, with the arguments that each takes. */
const KEYS = new Map([
  ['a.b', ''],
  ['a.c', ''],
  ['a.d', ''],
  ['a.owed', 'amount'],
  ['a.two', 'group, name'],
]);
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
    ['a translation with a part', '<p><Msg key="a.owed" args={{ amount: 1 }} /></p>'],
    ['the name of the app', '<h1>\n  Pitchkin\n</h1>'],
    ['signs and digits', '<p>1 + 2 = &nbsp;\u{2026} &amp; {n}</p>'],
    ['a value', "<p>{name}</p><p>{names['a']}</p><p>{show(x)}</p>"],
    ['a condition', "{#if a === 'open'}1{/if}<p>{a === 'open' ? 1 : 2}</p>"],
    [
      'a comment, a style and code',
      `${script("const a = b['x'];")}<!-- Hello --><style>p{top:0}</style>`,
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

  it('count as used where a text is shown, and in a table that has a reason', () => {
    const table = "const m = { one: 'a.b', two: `a.c` }; const n = 'a.d.e'; // 'a.d'\n";
    expect([...check(table, 'x.ts').used]).toEqual([]);
    const shown = `${table}// i18n-lint key: the keys of m\nconst x = t(m[y]);`;
    expect(check(shown, 'x.ts').problems).toEqual([]);
    expect([...check(shown, 'x.ts').used].sort()).toEqual(['a.b', 'a.c']);
    expect([...check('<Msg key="a.d" /><p>a.b</p>').used]).toEqual(['a.d']);
    // The translation names two keys itself.
    expect([...check("const a = 'a.b';", 'apps/web/src/lib/i18n/intl.ts').used]).toEqual(['a.b']);
  });
});

describe('a table of keys', () => {
  const TYPE = "import type { MessageKey } from './i18n/index.svelte.ts';\n";
  const at = (code: string, path = 'apps/web/src/lib/errors.ts') =>
    sourceProblems(path, TYPE + code, KEYS);

  it.each<[string, string]>([
    ['Record', "export const T: Record<Code, MessageKey> = { x: 'a.b', y: 'a.c' };"],
    [
      'satisfies',
      "export const T = { x: 'a.b', y: 'a.c' } as const satisfies Record<Code, MessageKey>;",
    ],
    ['a Partial', "const T: Partial<Record<Code, MessageKey>> = { x: 'a.b', y: 'a.c' };"],
    ['a list', "const T: readonly MessageKey[] = ['a.b', 'a.c'];"],
    ['a variable', "const T: MessageKey = x ? 'a.b' : 'a.c';"],
    [
      'a function',
      "function f(x: X): MessageKey {\n  switch (x) { case 'y': return 'a.b'; }\n  return 'a.c';\n}",
    ],
    ['an arrow', "const f = (x: X): MessageKey | null => (x ? 'a.b' : 'a.c');"],
  ])('counts its texts as used, by its type: %s', (_, code) => {
    for (const path of ['apps/web/src/lib/errors.ts', 'apps/web/src/routes/x.svelte']) {
      const source = path.endsWith('.ts') ? TYPE + code : script(TYPE + code);
      const { problems, used } = sourceProblems(path, source, KEYS);
      expect(problems, path).toEqual([]);
      expect([...used].sort()).toEqual(['a.b', 'a.c']);
    }
  });

  it('does not count what only looks like one', () => {
    expect([...at("const T: Record<Code, string> = { x: 'a.b' };").used]).toEqual([]);
    expect([...at("const T = { x: 'a.b' };\nconst k = 'a.c' as MessageKey;").used]).toEqual([]);
  });

  it('has only keys that have a text', () => {
    expect(at("const T: Record<Code, MessageKey> = { x: 'a.x' };").problems).toEqual([
      'apps/web/src/lib/errors.ts:2: there is no text with the key a.x',
    ]);
  });

  it('needs a reason where a text takes arguments, since nobody compares them', () => {
    const table = "export const T: Record<Code, MessageKey> = { x: 'a.owed', y: 'a.b' };";
    expect(at(table).problems).toEqual([
      expect.stringContaining('a.owed takes the arguments (amount)'),
    ]);
    const excused = at(`// i18n-lint key: errors.test.ts shows each with its amount\n${table}`);
    expect(excused.problems).toEqual([]);
    expect([...excused.used].sort()).toEqual(['a.b', 'a.owed']);
    const code = "function f(): MessageKey {\n  return 'a.owed';\n}";
    expect(at(code).problems).toHaveLength(1);
    expect(at(`// i18n-lint key: errors.test.ts shows it\n${code}`).problems).toEqual([]);
  });

  it('is used by another file, which says who checks it', () => {
    const call =
      '<!-- i18n-lint key: errorKey() has only texts without arguments -->\n<p>{t(errorKey(code))}</p>';
    expect(check(call).problems).toEqual([]);
  });

  it('can be a constant beside its use', () => {
    expect(
      check(
        script("const k = x ? 'a.b' : 'a.c';\nconst a = { amount: 1 };") + "{t(k)}{t('a.owed', a)}",
      ).problems,
    ).toEqual([]);
    expect(check(script('const a = { amout: 1 };') + "{t('a.owed', a)}").problems).toHaveLength(1);
  });
});

const SHOWN = "import { t } from '../i18n/index.svelte.ts';\n";
describe('the arguments of a text', () => {
  it.each<[string, string, string]>([
    ['no argument', "<p>{t('a.owed')}</p>", 'a.owed takes the arguments (amount), not ()'],
    ['another name', "<p>{t('a.owed', { amout: 1 })}</p>", '(amount), not (amout)'],
    ['one more', "<p>{t('a.owed', { amount: 1, n: 2 })}</p>", '(amount), not (amount, n)'],
    ['one that it has not', "<p>{t('a.b', { n: 2 })}</p>", 'a.b takes the arguments (), not (n)'],
    ['one too few', "<p>{t('a.two', { name })}</p>", '(group, name), not (name)'],
    ['Msg without', '<Msg key="a.owed" />', '(amount), not ()'],
    ['Msg with another', '<Msg key="a.owed" args={{ amout: 1 }} />', '(amount), not (amout)'],
    ['one branch', "<p>{t(x ? 'a.owed' : 'a.b', { amount: 1 })}</p>", 'a.b takes'],
    ['a label', "<Card title={t('a.owed')} />", '(amount), not ()'],
    ['an object from elsewhere', "<p>{t('a.owed', args)}</p>", 'the arguments are not written out'],
    ['a spread', "<p>{t('a.owed', { ...args })}</p>", 'the arguments are not written out'],
    ['a name that is put together', "<p>{t('a.owed', { [k]: 1 })}</p>", 'arguments are not'],
    ['Msg with a spread', '<Msg {...rest} />', 'the key is not written out'],
    ['a key from elsewhere', '<p>{t(key)}</p>', 'the key is not written out'],
    ['Msg with a key from elsewhere', '<Msg {key} />', 'the key is not written out'],
    ['a key that is put together', '<p>{t(`a.${b}`)}</p>', 'the key is not written out'],
    [
      'a key by its type',
      `${script('')}<p>{t('a.b' as MessageKey)}</p>`,
      'the key is not written out',
    ],
    ['half a key', "<p>{t(x ? 'a.b' : y)}</p>", 'the key is not written out'],
    ['t under another name', script(SHOWN.replace('{ t }', '{ t as say }')), 'under its own name'],
    ['all of it', script(SHOWN.replace('{ t }', '* as i')), 'under its own name'],
    ['its pieces', script(SHOWN.replace('{ t }', '{ parts }')), 'under its own name'],
    ['t given on', script(`${SHOWN}const say = t;`), 't may only be used in place'],
    ['t in a list', script(`${SHOWN}show([t], { t });`), 't may only be used in place'],
    ['Msg renamed', script("import Text from './Msg.svelte';"), 'under its own name'],
    ['Msg given on', script("import Msg from './Msg.svelte';\nconst X = Msg;"), 'Msg may only be'],
  ])('may not be: %s', (_, source, word) => {
    expect(check(source).problems.join('\n')).toContain(word);
  });

  it.each<[string, string]>([
    ['the same names', "<p>{t('a.two', { name: { raw: name }, group })}</p>"],
    ['a name in quotes', "<p>{t('a.owed', { 'amount': 1 })}</p>"],
    ['a choice of texts', "<p>{t(x ? 'a.b' : 'a.c')}</p>"],
    ['a call under its name', script(`${SHOWN}const a = $derived(t('a.b')); const b = x.t;`)],
    [
      'a reason',
      script(`// i18n-lint key: events.test.ts has each kind\nconst a = t(KEYS[kind]);`),
    ],
    ['a reason in the page', '<p>\n<!-- i18n-lint key: a test has each -->\n{t(k, args)}\n</p>'],
    ['a reason for Msg', '<!-- i18n-lint key: a test has each -->\n<Msg key={k} {args} />'],
  ])('may be: %s', (_, source) => {
    expect(check(source).problems).toEqual([]);
  });
});

describe('a reason', () => {
  it.each<[string, string, string]>([
    ['is given', "// i18n-lint words:\nconst a = 'Hello';", 'is written out'],
    ['is right above', "// i18n-lint words: a name\n\nconst a = 'Hello';", 'is written out'],
    ['is of the same kind', "// i18n-lint key: a name\nconst a = 'Hello';", 'is written out'],
    [
      'does not reach into code',
      "// i18n-lint words: a name\nconst f = () => {\n  return 'Hello';\n};",
      ':4: "Hello" is written out',
    ],
    ['is needed', '// i18n-lint words: a name\nconst a = 1;', 'nothing on the next line needs'],
  ])('only counts when it %s', (_, code, word) => {
    expect(check(script(code)).problems.join('\n')).toContain(word);
  });
});

/** What a review tried: words that no translation has. Each stands alone, and each is refused. */
const TRIED: [string, string][] = [
  ['a prop of ours', '<Field label="Email" />'],
  ['a hint', '<Field hint="Only friends see it" />'],
  ['an error', '<Field error="Too short" />'],
  ['a note', '<Name {name} note="Left the group" />'],
  ['a password shown', '<Field showLabel="Show" hideLabel={t("a.b")} />'],
  ['a password hidden', '<Field showLabel={t("a.b")} hideLabel="Hide" />'],
  ['a banner put away', '<Banner dismissLabel="Dismiss" />'],
  ['an action', "<Banner action={{ label: 'Retry', run }} />"],
  ['a name that is a word', '<Name name="Somebody" />'],
  ['a name that is no word of ours', '<Tile name="somebody" />'],
  ['a tab', script("const items = [{ id, label: 'Groups', icon }];")],
  ['a list of tabs in place', "<TabBar items={[{ id, label: 'Groups' }]} />"],
  ['a variable', script("let error = $state('');\nerror = 'That did not work';") + '{error}'],
  ['a constant', script("const label = 'Hello there';") + '<p>{label}</p>'],
  ['a default', script("const { label = 'Close' } = $props();")],
  ['a list of texts', "<p>{['Yes', 'No'][n]}</p>"],
  ['a table of texts', "<p>{{ a: 'Yes' }[k]}</p>"],
  ['a choice in $derived', script("const w = $derived(n === 1 ? 'person' : 'people');")],
  ['a text from a function', script("function word() {\n  return 'people';\n}")],
  ['a text given to a function', "<p>{upper('hello')}</p>"],
  ['a text behind a method', "<p>{'Hello'.trim()}</p>"],
  ['a snippet', "{@render row('Hello')}"],
  ['a constant of the page', "{#if a}{@const w = 'Hello'}{w}{/if}"],
  ['a list in the page', "{#each ['Yes', 'No'] as w (w)}{w}{/each}"],
  ['an error that is shown', script("error = new Error('It failed');")],
  ['an alert', script("alert('Saved');")],
  ['a description', '<div aria-description="A sheet"></div>'],
  ['a role in words', '<div aria-roledescription="slide"></div>'],
  ['a value in words', '<div aria-valuetext="half"></div>'],
  ['a button of an input', '<input type="submit" value="Send" />'],
  ['a group of options', '<optgroup label="Friends"></optgroup>'],
  [
    'a description of the page',
    '<svelte:head><meta name="description" content="Share" /></svelte:head>',
  ],
  ['a style that writes', '<p>1</p><style>p::before{content:"New"}</style>'],
  ['a style in place', '<p style:content="\'New\'">1</p>'],
  ['the title of the window', script("document.title = 'Groups';")],
];

/** What a reviewer wrote on an ordinary day, in the script of a component. None of it is a word. */
const ORDINARY = [
  "addEventListener('keydown', onkey);",
  "if (event.key === 'Escape') close();",
  "localStorage.getItem('pk-theme');",
  "el.querySelector('input')?.focus();",
  "goto('/groups');",
  'goto(`/groups/${id}`);',
  "fetch('/api/x', { method: 'POST', headers: { 'content-type': 'application/json' } });",
  "el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });",
  "matchMedia('(prefers-reduced-motion: reduce)');",
  "setContext('sheet', open);",
  "throw new Error('no person is chosen');",
  "crypto.subtle.digest('SHA-256', bytes);",
  'navigator.clipboard.writeText(link);',
  'navigator.share({ url: link });',
  "const parts = text.split(', ');",
  'const id = `row-${n}`;',
  "const id = 'row-' + n;",
  "root.dataset['theme'] = 'dark';",
  "root.dataset['theme'] = theme;",
  "document.visibilityState === 'visible';",
  "new Intl.PluralRules('en');",
  "let kind: 'a' | 'b' = $state('a');",
  "let tab = $state('open');",
  "const TABS = ['open', 'paid'] as const;",
  "typeof x === 'string';",
  "getComputedStyle(el).getPropertyValue('--accent');",
  "input.setCustomValidity('');",
  "navigator.locks.request('pitchkin-sync', run);",
  "indexedDB.open('pitchkin', 1);",
  "new Blob([text], { type: 'text/plain' });",
  "const key = ok ? 'a.b' : 'c.d';",
  "const text = ok ? t('a.b') : t('c.d');",
  "const line = t('e.f', { name: { raw: name } });",
  "const args = { name: { raw: name } }; t('e.f', args);",
  "t('e.f', { name });",
];
/** The same in the page. */
const ORDINARY_PAGE = [
  '<p class="amount big">{x}</p>',
  "<p class={['amount', { big }]}>{x}</p>",
  "<p class={big ? 'amount' : 'small'}>{x}</p>",
  '<input inputmode="decimal" enterkeyhint="done" autocomplete="off" />',
  '<Field kind="email" name="mail" bind:value />',
  '<Field inputmode="decimal" bind:value />',
  '<Icon name="close" />',
  '<Icon name={open ? "close" : "plus"} />',
  '<Row href="/groups/{id}">{x}</Row>',
  '<Row href={`/groups/${id}`}>{x}</Row>',
  '<Chart size="large" />',
  '<p>{n} \u{D7} {m}</p>',
  '<p>{x ? "+" : "-"}</p>',
  '<svg><path d="M0 0L1 1" /></svg>',
  '<p data-testid="row">{x}</p>',
  '<p in:fly={{ y: 8, easing: cubicOut }}>{x}</p>',
];
/** What the lint said about an ordinary form with a list. */
const ORDINARY_FORM = [
  '<script lang="ts">\nawait fetch(path, { method: \'POST\', body });\n</script>\n',
  "<script lang=\"ts\">\nconst headers = new Headers({ 'content-type': 'application/json' });\n</script>\n",
  '<script lang="ts">\nsend(JSON.stringify({ type: \'invite\', email }));\n</script>\n',
  '<script lang="ts">\nconst channel = new BroadcastChannel(\'pitchkin\');\n</script>\n',
  '<script lang="ts">\nchannel.postMessage(\'changed\');\n</script>\n',
  '<script lang="ts">\nchannel.postMessage({ kind: \'changed\', id });\n</script>\n',
  '<script lang="ts">\nwindow.addEventListener(\'online\', retry);\n</script>\n',
  '<script lang="ts">\nconst stop = () => removeEventListener(\'online\', retry);\n</script>\n',
  '<script lang="ts">\na.localeCompare(b, undefined, { sensitivity: \'base\' });\n</script>\n',
  '<script lang="ts">\nconst open = counts.get(\'open\') ?? 0;\n</script>\n',
  '<script lang="ts">\nlet state = $state(\'idle\');\n</script>\n',
  '<script lang="ts">\nfailed = \'offline\';\n</script>\n',
  "<script lang=\"ts\">\nconst kind = $derived(sure ? 'main' : 'quiet');\n</script>\n<Button {kind}>{x}</Button>",
  "<Button kind={sure ? 'main' : 'quiet'}>{x}</Button>",
  "<script lang=\"ts\">\nconst TONES = { late: 'warn', gone: 'danger' } as const;\n</script>\n<Banner tone={TONES[why]}>{x}</Banner>",
];
/** The few of them that still need a type, or their place in t(). */
const ALARMS = [
  "let tab = $state('open');",
  "const key = ok ? 'a.b' : 'c.d';",
  "let state = $state('idle');",
  "failed = 'offline';",
];
/** The 34 forms of words that the reviewer tried. */
const REVIEWED: [string, string][] = [
  [
    'words in a const',
    '<script lang="ts">\nconst label=\'Hello there\';\n</script>\n<p>{label}</p>',
  ],
  ['prop of a component', '<Field label="Email" />'],
  ['prop with braces', '<Field label={"Email"} hint={`Your email`} />'],
  [
    'error text state',
    "<script lang=\"ts\">\nlet error=$state('');\nconst f=()=>{error='That did not work';};\n</script>\n<p>{error}</p>",
  ],
  ['array index', "<p>{['Yes','No'][n]}</p>"],
  ['each over words', "{#each ['Yes','No'] as w}{w}{/each}"],
  ['object map', '<script lang="ts">\nconst W={a:\'Yes\'} as const;\n</script>\n<p>{W[k]}</p>'],
  ['String()', "<p>{String('Hello')}</p>"],
  ['joined', "<p>{['Hello', name].join(' ')}</p>"],
  ['concat', "<p>{'Hello '.concat(name)}</p>"],
  ['{@const}', "{#if a}{@const w='Hello'}<p>{w}</p>{/if}"],
  [
    'derived',
    "<script lang=\"ts\">\nconst w=$derived(n===1?'person':'people');\n</script>\n<p>{n} {w}</p>",
  ],
  ['snippet argument', "{#snippet s(x)}{x}{/snippet}{@render s('Hello')}"],
  [
    'function that returns words',
    '<script lang="ts">\nconst w=()=>\'Hello\';\n</script>\n<p>{w()}</p>',
  ],
  ['aria-description', '<p aria-description="Hello"></p>'],
  ['aria-roledescription', '<p aria-roledescription="slide" aria-valuetext="half"></p>'],
  ['submit value', '<input type="submit" value="Send" />'],
  ['optgroup label', '<optgroup label="Groups"></optgroup>'],
  ['title in head', '<svelte:head><title>Hello</title></svelte:head>'],
  [
    'meta description',
    '<svelte:head><meta name="description" content="Hello there" /></svelte:head>',
  ],
  ['alert', '<script lang="ts">\nalert(\'Hello\');\n</script>\n'],
  ['content in CSS', '<p class="a"></p><style>.a::before{content:\'Hello\'}</style>'],
  ['cast key', '<script lang="ts">\nconst k=\'no.key\' as MessageKey;\n</script>\n<p>{t(k)}</p>'],
  [
    't under another name',
    "<script lang=\"ts\">\nimport {t as say} from './i18n/index.svelte.ts';\n</script>\n<p>{say('no.key' as MessageKey)}</p>",
  ],
  [
    'Msg with a variable key',
    '<script lang="ts">\nconst k=\'no.key\' as MessageKey;\n</script>\n<Msg key={k} />',
  ],
  ['key without its argument', "<p>{t('e.f')}</p>"],
  [
    'toLocaleString',
    "<script lang=\"ts\">\nconst x=(Number(m)/100).toLocaleString('en-US',{style:'currency',currency:'USD'});\n</script>\n",
  ],
  ['toFixed', '<p>${(Number(m)/100).toFixed(2)}</p>'],
  [
    'Intl destructured',
    '<script lang="ts">\nconst {NumberFormat: N}=Intl; new N(\'en\');\n</script>\n',
  ],
  [
    "Intl['Number'+'Format']",
    "<script lang=\"ts\">\nnew Intl['Number'+'Format']('en');\n</script>\n",
  ],
  [
    'DateTimeFormat',
    '<script lang="ts">\nnew Intl.DateTimeFormat(\'en-US\').format(0);\n</script>\n',
  ],
  ['dead code key', '<script lang="ts">\nvoid \'c.d\';\n</script>\n'],
  ['entity', '<p>&#72;i</p>'],
  ['name with more', '<p>Pitchkin for you</p>'],
];

describe('ordinary code', () => {
  const KNOWN = new Map([
    ['a.b', ''],
    ['c.d', ''],
    ['e.f', 'name'],
  ]);
  const alarms = (path: string, source: string): string[] =>
    sourceProblems(path, source, KNOWN).problems;

  it('raises an alarm in a component only where a kind has no type', () => {
    const all = [...ORDINARY.map(script), ...ORDINARY_PAGE, ...ORDINARY_FORM];
    expect(all).toHaveLength(66);
    const raised = all.filter(
      (source) => alarms('apps/web/src/lib/ui/X.svelte', source).length > 0,
    );
    expect(raised).toEqual(ALARMS.map(script));
  });

  it('raises none in a TypeScript file', () => {
    expect(ORDINARY.filter((code) => alarms('apps/web/src/lib/x.ts', code).length > 0)).toEqual([]);
  });

  it.each(REVIEWED)('hides no word: %s', (_, source) => {
    expect(alarms('apps/web/src/lib/x.svelte', source)).not.toEqual([]);
  });

  it.each<[string, string]>([
    [
      'a type from elsewhere',
      script("let error: ErrorCode | null = $state('offline');\nerror = 'gone';"),
    ],
    ['a table of a type from elsewhere', script("const T: Record<Why, Tone> = { a: 'warn' };")],
    ['a table that satisfies one', script("const T = { a: 'warn' } satisfies Record<Why, Tone>;")],
    ['a function that gives one', script("const f = (a: A): Tone => (a ? 'warn' : 'info');")],
    ['classes by a condition', '<Card class={{ wide: a, narrow: b }}>{x}</Card>'],
    [
      'a selector with spaces',
      script("el.querySelector('nav a[href]');\nel.closest('dialog form');"),
    ],
    [
      'a selector that is tried',
      script("el.matches('nav button');\nel.querySelectorAll('ul li');"),
    ],
    ['a question about the screen', script("matchMedia('(min-width: 40em) and (hover: hover)');")],
    [
      'a name for other code',
      script("seen.set('pk-seen', now);\nhub.on('sync-done', run);\ndb.open('pitchkin');"),
    ],
    ['a stored choice', script("localStorage.setItem('pk-theme', 'dark');")],
    [
      'a list of kinds',
      script("const TABS = ['open'] as const;") + '{#each TABS as tab}<X id={tab} />{/each}',
    ],
  ])('may be %s', (_, source) => {
    expect(check(source).problems).toEqual([]);
  });

  it.each<[string, string]>([
    [
      'a kind that is shown',
      script("const w = $derived(a ? 'person' : 'people');") + '<X kind={w} />{w}',
    ],
    ['a list that is shown', script("const W = ['person'] as const;") + '{#each W as w}{w}{/each}'],
    ['a table that is shown', script("const W = { a: 'person' } as const;") + '<p>{W[k]}</p>'],
    [
      'one that is shown later',
      script("const W = { a: 'person' } as const;\nconst w = $derived(W[k]);") + '{w}',
    ],
    ['one for a prop with words', script("const w: Word = 'person';") + '<Card title={w} />'],
    ['one for a snippet', script("const W = ['person'] as const;") + '{@render row(W[0])}'],
    ['a string by its type', script("const w: string = 'people';")],
    ['a table of strings', script("const W: Record<Kind, string> = { a: 'people' };")],
    ['a part of an object with a type', script("const p: Person = { name: 'somebody' };")],
    ['a notice', script("navigator.share({ title: 'Trip', url });")],
    ['what a field complains about', script("input.setCustomValidity('Too short');")],
    ['a sentence as a kind', '<Banner tone="Not sent" />'],
    ['a sentence that a store is given', script("error.set('That did not work');")],
    ['a sentence behind a choice', script("error.set(a ? 'Not sent' : 'gone');")],
    ['a word beside a value', script('note.set(`${n} people`);')],
    ['a word with a capital', script("sheet.open('Settings');")],
    ['a question', script("dialog.request('Delete this group?');")],
    ['a notice by its call', script("toast.on('It is saved');\nlist.append('Nobody yet');")],
    ['the second argument of a listener', script("on('open', 'people');")],
  ])('may not be %s', (_, source) => {
    expect(check(source).problems).not.toEqual([]);
  });
});

describe('words that no translation has', () => {
  it.each(TRIED)('are refused as %s', (_, source) => {
    expect(check(source).problems).not.toEqual([]);
  });

  it.each<[string, string]>([
    [
      'kinds that the file compares',
      script("let step = $state('code');\nif (step === 'code') a();"),
    ],
    ['kinds that a type names', script("let step: 'code' | 'done' = $state('code');")],
    ['kinds for a component', '<Button kind="quiet" /><Icon name="close" /><Banner tone="info" />'],
    ['a role for a component', "<Live role={a ? 'alert' : 'status'} />"],
    ['routes', script("goto('/you');\ngoto(resolve('/g/[id]', { id }));")],
    ['the end of an id', script('const hint = `${id}-hint`;')],
    ['what is imported', script("import a from './a.ts';\nconst b = import('./b.ts');")],
    ['plain attributes', "<input type={a ? 'email' : 'text'} value={b} class=\"one two\" />"],
    ['the value of an option', '<option value="usd">{name}</option>'],
    ['a style without words', '<p>1</p><style>p::before{content:"";color:red}</style>'],
    ['a cased switch', script("switch (a) { case 'open': b(); }")],
    ['a reason', script("// i18n-lint words: the names of icons\nconst A = { a: 'close' };")],
  ])('are not %s', (_, source) => {
    expect(check(source).problems).toEqual([]);
  });

  it.each<[string, string]>([
    ['a sentence', "export const a = 'That did not work';"],
    ['a word beside a value', 'export const a = `${n} people`;'],
    ['a word with a capital', "export const a = { b: 'Retry' };"],
    ['a word in another alphabet', "export const a = '\u{434}\u{430}';"],
  ])('are refused in a TypeScript file as %s', (_, code) => {
    expect(check(code, 'apps/web/src/lib/x.ts').problems).toHaveLength(1);
  });

  it('are not the errors, the kinds and the paths of a TypeScript file', () => {
    const code =
      "throw new RangeError('no such day');\nexport const a = { k: 'group.create', d: 'M10 14a4 4', h: 'SHA-256' };";
    expect(check(code, 'apps/web/src/lib/x.ts').problems).toEqual([]);
    // Beside a route the rules of a component count.
    expect(check("export const a = 'people';", 'apps/web/src/routes/x.ts').problems).toHaveLength(
      1,
    );
  });
});

describe('numbers', () => {
  it.each([
    'new Intl.NumberFormat("en")',
    'globalThis.Intl["NumberFormat"]("en")',
    'const { NumberFormat } = Intl',
    'const { NumberFormat: Format } = Intl',
    'new Intl.DateTimeFormat("en")',
    'const I = Intl',
    'n.toLocaleString()',
    'at.toLocaleDateString("en")',
    'n["toFixed"](2)',
    'n.toFixed(2)',
  ])('are not written with %s', (code) => {
    expect(check(code, 'apps/web/src/lib/x.ts').problems).toEqual([
      expect.stringMatching(/^apps\/web\/src\/lib\/x\.ts:1: .*intl\.ts/),
    ]);
    expect(check(script(code)).problems[0]).toContain('intl.ts');
    expect(check(code, 'apps/web/src/lib/i18n/intl.ts').problems).toEqual([]);
  });

  it('leave a comment and what writes nothing alone', () => {
    const code =
      '// Intl.NumberFormat\nnew Intl.Segmenter();\nnew Intl.PluralRules("en");\nIntl.getCanonicalLocales(a);';
    expect(check(code, 'x.ts').problems).toEqual([]);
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

  it('finds the keys of a table in one file that another shows', () => {
    messages({ 'a.b': text('Hi'), 'err.gone': text('It is gone'), 'err.offline': text('No net') });
    write(
      'src/lib/errors.ts',
      "import type { MessageKey } from './i18n/index.svelte.ts';\nconst T: Record<Code, MessageKey> = { gone: 'err.gone', offline: 'err.offline' };\nexport const errorKey = (code: Code): MessageKey => T[code];",
    );
    write(
      'src/routes/+page.svelte',
      "<p>{t('a.b')}</p>\n<!-- i18n-lint key: errorKey() has only texts without arguments -->\n<p>{t(errorKey(code))}</p>",
    );
    expect(i18nProblems(app).problems).toEqual([]);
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
    write('src/app.css', 'p::after { content: "New"; }');
    write('src/lib/ui/Card.svelte', '<p>1</p>\n<p>Hello</p>');
    expect(i18nProblems(app).problems).toEqual([
      expect.stringMatching(/^apps\/web\/src\/lib\/ui\/Card\.svelte:2: .*Hello/),
      'apps/web/src/app.css: writes words with content',
    ]);
  });

  it('prints how many keys and languages the app has', () => {
    const run = spawnSync(process.execPath, ['scripts/i18n-lint.mjs'], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    const [, count] = /^i18n: ok \([1-9]\d* keys?, (\d+) languages?\)\n$/.exec(run.stdout) ?? [];
    expect(Number(count)).toBe(LANGUAGES.filter((name) => name !== MADE_UP).length);
    expect(run.status).toBe(0);
  });
});
