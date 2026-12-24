import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { uiProblems } from '../ui-lint.mjs';

/** Puts code into a component. */
const script = (code: string): string => `<script lang="ts">\n${code}\n</script>\n`;
const page = (code: string): string => script(`import { page } from '$app/state';\n${code}`);

/** What is refused: its name, the text, the line of the problem, and a word of the message. */
const REFUSED: [string, string, number, string][] = [
  ['{@html}', '<p>a</p>\n{@html text}', 2, '{@html}'],
  ['{@html} in a block', '{#if a}\n  <p>{@html text}</p>\n{/if}', 2, '{@html}'],
  ...['innerHTML', 'outerHTML', 'srcdoc'].flatMap((name): [string, string, number, string][] => [
    [name, script(`node.${name} = text;`), 2, name],
    [`${name} by its text`, script(`node['${name}'] = text;`), 2, name],
    [`${name} through an object`, script(`Object.assign(node, { ${name}: text });`), 2, name],
    [`${name} as an attribute`, `<div ${name}="a"></div>`, 1, name],
  ]),
  [
    'insertAdjacentHTML',
    script("node.insertAdjacentHTML('beforeend', text);"),
    2,
    'insertAdjacentHTML',
  ],
  ['document.write', script('document.write(text);'), 2, 'document.write'],
  ['document.writeln', script('window.document.writeln(text);'), 2, 'document.write'],
  ['document.write of a node', script('node.ownerDocument.write(text);'), 2, 'document.write'],
  ['eval', script('eval(text);'), 2, 'eval'],
  ['eval behind a comma', script('(0, eval)(text);'), 2, 'eval'],
  ['eval of the window', script('globalThis.eval(text);'), 2, 'eval'],
  ['new Function', script('const f = new Function(text);'), 2, 'Function'],
  ['Function without new', script('const f = Function(text);'), 2, 'Function'],
  ['setTimeout with a string', script("setTimeout('a()', 1);"), 2, 'setTimeout'],
  ['setInterval with a template', script('window.setInterval(`a(${b})`, 1);'), 2, 'setInterval'],
  ['setTimeout with a joined string', script("setTimeout('a(' + b + ')', 1);"), 2, 'setTimeout'],
  ['code in the markup', '<button onclick={() => (node.innerHTML = a)}>a</button>', 1, 'innerHTML'],
  ['code in the module script', '<script module lang="ts">\neval(a);\n</script>', 2, 'eval'],
  ['bind:innerText', '<p bind:innerText={a}></p>', 1, 'bind:innerText'],
  ['bind:textContent', '<p bind:textContent={a}></p>', 1, 'bind:textContent'],
  ['bind:innerHTML', '<p bind:innerHTML={a}></p>', 1, 'bind:innerHTML'],
  [
    'svelte:element with a value',
    '<svelte:element this={tag}>a</svelte:element>',
    1,
    'svelte:element',
  ],
  ['a style attribute', '<p style="color: red">a</p>', 1, 'style='],
  ['a style attribute with a value', '<p style={a}>a</p>', 1, 'style='],
  ['a style attribute on a component', '<Card style="color: red" />', 1, 'style='],
  ['a spread on an element', '<p {...rest}>a</p>', 1, 'spread'],
  ['a spread on svelte:element', '<svelte:element this={"p"} {...rest} />', 1, 'spread'],
  ['a spread on the body', '<svelte:body {...rest} />', 1, 'spread'],
  ['an inline handler', '<button onclick="a()">a</button>', 1, 'onclick'],
  ...['href', 'src', 'srcset', 'class'].flatMap((name): [string, string, number, string][] => [
    [`${name} with a value`, `<a\n  ${name}={a}>a</a>`, 2, name],
    [`${name} with a value inside a text`, `<a ${name}="/x/{a}">a</a>`, 1, name],
    [`${name} in short form`, `<a {${name}}>a</a>`, 1, name],
    [`${name} for a component`, `<Card ${name}={a} />`, 1, name],
  ]),
  ['style: with a value', '<p style:width={a}>a</p>', 1, 'style:width'],
  ['style: in short form', '<p style:width>a</p>', 1, 'style:width'],
  ['an exception without a reason', '<!-- ui-lint: -->\n<a href={a}>a</a>', 2, 'href'],
  ['an exception two lines above', '<!-- ui-lint: a path -->\n\n<a href={a}>a</a>', 3, 'href'],
  [
    'an exception for the element before',
    '<!-- ui-lint: a path -->\n<b>b</b>\n<a href={a}>a</a>',
    3,
    'href',
  ],
  ['another comment', '<!-- a path -->\n<a href={a}>a</a>', 2, 'href'],
  [
    'an exception for a style attribute',
    '<!-- ui-lint: a color -->\n<p style={a}>a</p>',
    2,
    'style=',
  ],
  ['page.url.hash', page('const a = page.url.hash;'), 3, '.hash'],
  ['hash by its text', page("const a = page.url['hash'];"), 3, '.hash'],
  ['hash taken apart', page('const { hash } = page.url;'), 3, '.hash'],
  ['hash taken apart in one go', page('const { url: { hash } } = page;'), 3, '.hash'],
  ['hash through a name', page('const url = $derived(page.url);\nconst a = url.hash;'), 4, '.hash'],
  ['hash in the markup', `${page('')}<p>{page.url.hash}</p>`, 5, '.hash'],
  [
    'hash of a page with another name',
    script("import { page as here } from '$app/state';\nconst a = here.url.hash;"),
    3,
    '.hash',
  ],
  [
    'hash of the older page',
    script("import { page } from '$app/stores';\nconst a = $page.url.hash;"),
    3,
    '.hash',
  ],
];

/** What passes, close to what is refused. */
const PASSED: [string, string][] = [
  ['text', '<p>{text}</p>'],
  ['a comment about innerHTML', script('// never node.innerHTML = text')],
  ['a text about innerHTML', '<p>innerHTML, eval(a) and {@const b = 1}</p>'],
  ['a writer', script('stream.write(text);')],
  ['a timer with a function', script('setTimeout(() => a(), 1);')],
  ['bind:value', '<input bind:value={a} />'],
  ['svelte:element with a literal', '<svelte:element this={"p"}>a</svelte:element>'],
  ['svelte:element with a text', '<svelte:element this="p">a</svelte:element>'],
  ['a spread on a component', '<Button {...rest} />'],
  ['a spread in an object', script('const a = { ...b };')],
  [
    'fixed values',
    '<a href="/you" class="row">a</a><img src="/a.svg" srcset="/b.svg 2x" alt="" />',
  ],
  ['class: with a condition', '<p class:open={a}>a</p>'],
  ['style: with a fixed value', '<p style:width="1px">a</p>'],
  ['a handler', '<button onclick={send}>a</button>'],
  [
    'an exception with a reason',
    '<!-- ui-lint: a path made of a group id -->\n<a\n  href={a}\n  class="b {c}">a</a>',
  ],
  [
    'an exception inside a block',
    '{#if a}\n  <!-- ui-lint: a width in percent -->\n  <p style:width={b}>a</p>\n{/if}',
  ],
  ['the hash of something else', page('const a = digest.hash;\nconst b = location.hash;')],
  ['the path of the page', page('const a = page.url.pathname;')],
  ['a page of its own', script('const a = page.url.hash;')],
];

describe('ui-lint', () => {
  it.each(REFUSED)('refuses %s', (_, source, line, word) => {
    const problems = uiProblems('apps/web/src/x.svelte', source);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`^apps/web/src/x\\.svelte:${line}: `));
    expect(problems[0]).toContain(word);
  });

  it.each(PASSED)('passes %s', (_, source) => {
    expect(uiProblems('apps/web/src/x.svelte', source)).toEqual([]);
  });

  it('reads TypeScript files too', () => {
    const problems = uiProblems(
      'apps/web/src/x.ts',
      'type A = { readonly a: string };\nexport const f = <T,>(a: T): T => a;\nnode!.innerHTML = a as string;\n',
    );
    expect(problems).toEqual([expect.stringMatching(/^apps\/web\/src\/x\.ts:3: .*innerHTML/)]);
    expect(uiProblems('apps/web/src/x.ts', 'export const a = "</script>";\n')).toEqual([]);
  });

  it('refuses a file that it cannot read, instead of passing it', () => {
    expect(uiProblems('apps/web/src/x.svelte', '<p>\n{#if}</p>')).toEqual([
      expect.stringMatching(/^apps\/web\/src\/x\.svelte:\d+: cannot be read: /),
    ]);
  });

  it('passes the app as it is', () => {
    const run = spawnSync(process.execPath, ['scripts/ui-lint.mjs'], { encoding: 'utf8' });
    expect([run.status, run.stdout.trim(), run.stderr]).toEqual([0, 'ui-lint: ok', '']);
  });
});
