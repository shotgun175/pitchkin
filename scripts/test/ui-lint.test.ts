import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appProblems, BY_HAND, uiProblems } from '../ui-lint.mjs';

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
  ['an exception without a reason', '<!-- ui-lint href: -->\n<a href={a}>a</a>', 2, 'href'],
  ['an exception two lines above', '<!-- ui-lint href: a path -->\n\n<a href={a}>a</a>', 3, 'href'],
  [
    'an exception for the element before',
    '<!-- ui-lint href: a path -->\n<b>b</b>\n<a href={a}>a</a>',
    3,
    'href',
  ],
  ['another comment', '<!-- a path -->\n<a href={a}>a</a>', 2, 'href'],
  ['page.url.hash', page('const a = page.url.hash;'), 3, '.hash'],
  ['hash by its text', page("const a = page.url['hash'];"), 3, '.hash'],
  ['hash taken apart', page('const { hash } = page.url;'), 3, '.hash'],
  ['hash taken apart in one go', page('const { url: { hash } } = page;'), 3, '.hash'],
  ['the address under another name', page('const url = $derived(page.url);'), 3, '.hash'],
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
    2,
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
    '<!-- ui-lint href class: a path made of a group id, a color of the list -->\n<a\n  href={a}\n  class="b {c}">a</a>',
  ],
  [
    'an exception inside a block',
    '{#if a}\n  <!-- ui-lint style:width: a width in percent -->\n  <p style:width={b}>a</p>\n{/if}',
  ],
  ['the hash of something else', page('const a = digest.hash;')],
  ['the path of the page', page('const a = page.url.pathname;')],
  ['a page of its own', script('const a = page.url.hash;')],
];

const TRUSTED = 'Trusted Types refuse the text';
const HARMLESS = 'nothing to stop';

/**
 * The forms that a review tried against an older lint. Each is refused, by a word of the message, or stopped
 * by something else, which policy.test.ts shows in both browsers, or does no harm, and says why.
 */
const TRIED: [string, string, string | { stoppedBy: string; why: string }][] = [
  [
    'createRawSnippet',
    script("import { createRawSnippet } from 'svelte';\nconst x = createRawSnippet(a);"),
    'createRawSnippet',
  ],
  [
    "Svelte's own from_html",
    script("import * as $ from 'svelte/internal/client';\n$.from_html(name)();"),
    'svelte/internal/client',
  ],
  [
    'a policy of its own',
    script("trustedTypes.createPolicy('a', { createHTML: (x) => x });"),
    'trustedTypes',
  ],
  ["'inner' + 'HTML'", script("el['inner' + 'HTML'] = name;"), 'innerHTML'],
  ['a name in a template', script('el[`innerHTML`] = name;'), 'innerHTML'],
  [
    'a computed key',
    script("const k = 'inner' + 'HTML';\nObject.assign(el, { [k]: name });"),
    'Object.assign',
  ],
  ['a key as a text', script("Object.assign(el, { 'innerHTML': name });"), 'innerHTML'],
  ['Reflect.set', script("Reflect.set(el, 'innerHTML', name);"), 'Reflect'],
  ['a write inside a pattern', script('({ a: el.innerHTML } = { a: name });'), 'innerHTML'],
  ['DOMParser', script("new DOMParser().parseFromString(name, 'text/html');"), 'DOMParser'],
  [
    'createContextualFragment',
    script('document.createRange().createContextualFragment(name);'),
    'createContextualFragment',
  ],
  ['setHTMLUnsafe', script('el.setHTMLUnsafe(name);'), 'setHTMLUnsafe'],
  ['setHTML', script('el.setHTML(name);'), 'setHTML'],
  ['parseHTMLUnsafe', script('Document.parseHTMLUnsafe(name);'), 'parseHTMLUnsafe'],
  [
    'the text of a script',
    script("const e = document.createElement('script');\ne.text = name;"),
    'document',
  ],
  [
    'the address of a script',
    script("const e = document.createElement('script');\ne.src = name;"),
    '.src',
  ],
  ['an element by its name', script('document.createElement(name);'), 'document'],
  ['document under another name', script('const d = document;\nd.write(name);'), 'document'],
  ['write taken apart', script('const { write } = document;'), 'document'],
  ["document['write']", script("document['write'](name);"), 'document.write'],
  ["window['eval']", script("window['eval'](name);"), 'eval'],
  ['Function under another name', script('const F = Function;\nF(name)();'), 'Function'],
  ['the constructor of a function', script('(() => {}).constructor(name)();'), 'constructor'],
  [
    'setTimeout with a name',
    script('setTimeout(name, 1);'),
    { stoppedBy: TRUSTED, why: 'most timers are given the name of a function' },
  ],
  [
    'setTimeout under another name',
    script("const later = setTimeout;\nlater('a()', 1);"),
    { stoppedBy: TRUSTED, why: 'as above' },
  ],
  ["setAttribute('href')", script("el.setAttribute('href', name);"), 'setAttribute'],
  ["setAttribute('style')", script("el.setAttribute('style', name);"), 'setAttribute'],
  ["setAttribute('class')", script("el.setAttribute('class', name);"), 'setAttribute'],
  ["setAttribute('onclick')", script("el.setAttribute('onclick', name);"), 'setAttribute'],
  [
    'an attribute made by itself',
    script("const a = document.createAttribute('href');\nel.setAttributeNode(a);"),
    'setAttributeNode',
  ],
  ['.href', script('$effect(() => { el.href = name; });'), '.href'],
  ['Object.assign with href', script('Object.assign(el, { href: name });'), 'Object.assign'],
  ['Object.assign with a value', script('Object.assign(el, given);'), 'Object.assign'],
  ['.src', script('el.src = name;'), '.src'],
  ['location.href', script('location.href = name;'), 'location'],
  ['location.assign', script('location.assign(name);'), 'location'],
  ['window.open', script('window.open(name);'), 'open'],
  ['goto', script("import { goto } from '$app/navigation';\ngoto(name);"), 'goto'],
  ['.className', script('el.className = name;'), '.className'],
  ['classList.add', script('el.classList.add(name);'), 'classList'],
  ['style.cssText', script('el.style.cssText = name;'), '.cssText'],
  ['a property of style', script('el.style.background = name;'), '.style'],
  ['style.setProperty', script("el.style.setProperty('background', name);"), 'setProperty'],
  ['replaceSync', script('new CSSStyleSheet().replaceSync(name);'), 'replaceSync'],
  ['insertRule', script('document.styleSheets[0].insertRule(name);'), 'insertRule'],
  ['animate', script('el.animate({ backgroundImage: [name] }, 1);'), 'animate'],
  ['{@attach}', '<p {@attach (n) => { n.className = name; }}>a</p>', '{@attach}'],
  ['use:', '<a use:link={name}>a</a>', 'use:'],
  ['xlink:href', '<svg><a xlink:href={name}>a</a></svg>', 'xlink:href'],
  ['HREF', '<a HREF={name}>a</a>', 'HREF'],
  ['formaction', '<button formaction={name}>a</button>', 'formaction'],
  ['action', '<form action={name}></form>', 'action'],
  ['<object>', '<object data={name} title="a"></object>', '<object>'],
  ['poster', '<video poster={name}></video>', 'poster'],
  ['a fill, which may be a url()', '<svg><rect fill={name} /></svg>', 'fill'],
  ['an id, which scripts find', '<p id={name}>a</p>', 'id has a value'],
  [
    'a refresh',
    '<svelte:head><meta http-equiv="refresh" content={"0;url=" + name} /></svelte:head>',
    'http-equiv',
  ],
  ['a title', '<svelte:head><title>{name}</title></svelte:head>', '<svelte:head>'],
  ['srcDoc', '<iframe title="a" srcDoc={name}></iframe>', 'srcDoc'],
  ['a tag inside a text', '<svelte:element this="{tag}">a</svelte:element>', 'svelte:element'],
  ['href on svelte:element', '<svelte:element this={"a"} href={name} />', 'href'],
  [
    'a component that is given a text',
    '<Comp to={name} />',
    { stoppedBy: HARMLESS, why: 'its own elements are held to every rule' },
  ],
  [
    'class: with a text',
    '<p class:x={name}>a</p>',
    { stoppedBy: HARMLESS, why: 'it turns a class on that is written here' },
  ],
  ['a variable of the style', '<p style:--w="{name}">a</p>', 'style:--w'],
  [
    'a reason for one attribute, used by another',
    '<!-- ui-lint style:width: a width -->\n<a style:width={w} href={name}>a</a>',
    'href',
  ],
  [
    'a reason for one element, used by another',
    '<!-- ui-lint class: a color -->\n<b class={x}>b</b><a href={name}>a</a>',
    'href',
  ],
  ['page.url.href', page('const a = page.url.href;'), '.hash'],
  ['page.url given on', page('const h = (u) => u.hash;\nh(page.url);'), '.hash'],
  [
    'the address in afterNavigate',
    script(
      "import { afterNavigate } from '$app/navigation';\nafterNavigate(({ to }) => x(to?.url.hash));",
    ),
    '.hash',
  ],
  [
    'all of $app/state',
    script("import * as st from '$app/state';\nconst a = st.page.url.hash;"),
    '$app/state',
  ],
  ['the page given to a name later', page('let p;\np = page;\nconst a = p.url.hash;'), '.hash'],
  ['the page as a default', page('const f = (p = page) => p.url.hash;'), '.hash'],
  ['import() of a name', script('import(name);'), 'import()'],
  ['a worker by its name', script('new Worker(name);'), 'Worker'],
];

/** More that is refused, by a word of the message. */
const CLOSED: [string, string, string][] = [
  ['mount', script("import { mount } from 'svelte';"), 'mount'],
  ['hydrate under another name', script("import { hydrate as a } from 'svelte';"), 'hydrate'],
  ['all of svelte', script("import * as a from 'svelte';"), 'all of svelte'],
  ['mount given on', script("export { mount } from 'svelte';"), 'mount'],
  ['all of svelte given on', script("export * from 'svelte';"), 'all of svelte'],
  ['svelte by import()', script("import('svelte');"), 'all of svelte'],
  ['an unknown part of svelte', script("import { a } from 'svelte/legacy';"), 'svelte/legacy'],
  ['a script from elsewhere', script("import 'https://evil.example/x.js';"), 'https:'],
  ['a module of Node', script("import { readFileSync } from 'node:fs';"), 'node:fs'],
  ['import() of a data: script', script("import('data:text/javascript,1');"), 'data:'],
  ['bind:this', '<div bind:this={el}></div>', 'bind:this'],
  ['bind:this of a component', '<Card bind:this={card} />', 'bind:this'],
  ['an unknown binding', '<svelte:document bind:activeElement={a} />', 'bind:activeElement'],
  ['document taken from the window', script('const { document } = window;'), 'document'],
  ['history taken from the window', script('const { history: h } = globalThis;'), 'history'],
  ['a name of the window that is put together', script("window['loc' + b] = name;"), 'window[...]'],
  ['history', script("history.pushState(null, '', name);"), 'history'],
  ['history of the window', script('window.history.back();'), 'history'],
  ['open', script('open(name);'), 'open'],
  ['navigation', script('navigation.navigate(name);'), 'navigation'],
  ['the document of an element', script('el.ownerDocument.title = name;'), 'ownerDocument'],
  ['an id by hand', script('el.id = name;'), '.id'],
  ['an address inside a pattern', script('[el.href, { a: el.src }] = names;'), '.src'],
  ['an address by for', script('for (el.href of names);'), '.href'],
  [
    'Object.defineProperty',
    script("Object.defineProperty(el, 'href', { value: name });"),
    'Object.defineProperty',
  ],
  ['Object under another name', script('const { assign } = Object;'), 'Object'],
  ['<base>', '<base href="https://evil.example/" />', '<base>'],
  ['a script in the markup', '<div><script src="/a.js"></script></div>', '<script>'],
  ['a script by svelte:element', '<svelte:element this="script">a</svelte:element>', '<script>'],
  [
    'a refresh that is written out',
    '<svelte:head><meta http-equiv="refresh" content="0;url=/a" /></svelte:head>',
    'http-equiv',
  ],
  [
    'a block in the head',
    '<svelte:head>{#if a}<meta name="a" content="b" />{/if}</svelte:head>',
    '<svelte:head>',
  ],
  ['an unknown attribute', '<img alt="" longdesc={name} />', 'longdesc'],
  ['the older form of a reason', '<!-- ui-lint: a path -->\n<a href={a}>a</a>', 'href'],
  [
    'a reason that nothing needs',
    '<!-- ui-lint href class: a path -->\n<a href={a}>a</a>',
    'the reason names class',
  ],
  ['a reason above nothing', '<!-- ui-lint href: a path -->\n', 'not on the line above'],
  [
    'a reason for a style attribute',
    '<!-- ui-lint style: a color -->\n<p style={a}>a</p>',
    'style=',
  ],
  [
    'an id that is no id of Svelte',
    script('const id = other.id();') + '<p {id}>a</p>',
    'id has a value',
  ],
  ...[
    'name',
    '`/g/${name}`',
    "'https://evil.example'",
    "'//evil.example'",
    String.raw`'/\\evil.example'`,
    'resolve(name)',
    "'you'",
  ].map((address): [string, string, string] => [
    `goto(${address})`,
    script(
      `import { goto } from '$app/navigation';\nimport { resolve } from '$app/paths';\ngoto(${address});`,
    ),
    'goto takes a route',
  ]),
  [
    'goto under another name',
    script("import { goto as go } from '$app/navigation';\ngo(name);"),
    'goto takes',
  ],
  [
    'goto given on',
    script("import { goto } from '$app/navigation';\nconst go = goto;"),
    'goto takes',
  ],
  [
    'pushState',
    script("import { pushState } from '$app/navigation';\npushState(name, {});"),
    'pushState takes',
  ],
  [
    'redirect',
    script("import { redirect } from '@sveltejs/kit';\nredirect(307, name);"),
    'redirect takes',
  ],
  [
    'a resolve() of its own',
    script('const resolve = (a) => a;') + '<a href={resolve("/a")}>a</a>',
    'href has a value',
  ],
];

/** What a second review tried: other ways to the window, the address and the look, by a word of the message. */
const AROUND: [string, string, string][] = [
  [
    'the window under another name',
    script('const w = window;\nw.location.assign(name);'),
    'window',
  ],
  ['globalThis given on', script('show(globalThis);'), 'globalThis'],
  ['the window of the window', script('const w = window.self;'), 'self'],
  ['a location of anything', script('w.location = name;'), 'location'],
  ['a location taken apart', script('const { location } = e;'), 'location'],
  ['the window of an event', script('e.view.location.assign(name);'), 'location'],
  ['open of the window of an event', script('e.view.open(name);'), 'open'],
  ['any property of an element', script('e.currentTarget[k] = name;'), 'currentTarget[...]'],
  ['any property of a target', script('e.target[k] = name;'), 'target[...]'],
  ['the action of a form', script('e.currentTarget.action = name;'), '.action'],
  [
    'an attribute as an object',
    script('e.currentTarget.attributes.href.value = name;'),
    'attributes',
  ],
  ['a style taken apart', script('const { style } = e.currentTarget;'), '.style'],
  ['a style under another name', script('const s = e.currentTarget.style;'), '.style'],
  ['in: of its own', '<p in:f>a</p>', 'in:f'],
  ['out: of its own', '<p out:f>a</p>', 'out:f'],
  [
    'transition: of its own',
    script('const f = () => ({});') + '<p transition:f>a</p>',
    'transition:f',
  ],
  ['animate: of its own', '{#each a as b (b)}<p animate:f>a</p>{/each}', 'animate:f'],
  ['the hash of a url', script('const a = url.hash;'), '.hash'],
  ['the whole of a url', script('const a = url.href;'), '.hash'],
  ['the hash taken out of a url', script('const { hash } = url;'), '.hash'],
];

/** The same in the files that SvelteKit gives the address to. */
const LOADED: [string, string][] = [
  ['the hash', 'export const load = ({ url }) => x(url.hash);'],
  ['the whole address', 'export const load = ({ url }) => x(url.href);'],
  ['the address given on', 'export const load = ({ url }) => x(url);'],
  ['the address as a text', 'export const load = ({ url }) => `${url}`;'],
  ['another name', 'export const load = ({ url: u }) => x(u.hash);'],
  ['the event', 'export const load = (event) => x(event.url.hash);'],
];

/** What the app writes every day. */
const EVERYDAY: [string, string][] = [
  [
    'a route',
    script(
      "import { goto, pushState } from '$app/navigation';\nimport { resolve } from '$app/paths';\ngoto('/you');\ngoto(resolve('/g/[id]', { id }));\npushState('', { open: true });",
    ) + '<a href={resolve("/g/[id]", { id })}>a</a>',
  ],
  [
    'an id that Svelte made',
    script('const id = $props.id();') + '<input {id} /><label for={id}>a</label>',
  ],
  [
    'attributes that lead nowhere',
    '<input type={a} value={b} disabled={c} aria-label={d} placeholder={e} maxlength={3} data-raw={f} />',
  ],
  [
    'parts of svelte',
    script(
      "import { flip } from 'svelte/animate';\nimport { onMount, tick } from 'svelte';\nimport type { Snippet } from 'svelte';\nimport { type Component } from 'svelte';\nimport { SvelteMap } from 'svelte/reactivity';\nimport { fade } from 'svelte/transition';",
    ),
  ],
  [
    'things that only share a name',
    script(
      'let { open, history } = $props();\nopen();\nhistory.length;\nclient.history(g);\ndb.open();\nconst a = Object.assign({}, b);\nconst c = Object.keys(b);\nmap[key] = b;',
    ),
  ],
  [
    'types',
    script(
      'let el: Document | undefined;\nconst f = (a: typeof document): Function => b as Worker;',
    ),
  ],
  ['events of the window', '<svelte:window onhashchange={a} bind:scrollY={b} />'],
  [
    'the movements of Svelte',
    script(
      "import { fade as show, fly } from 'svelte/transition';\nimport { flip } from 'svelte/animate';",
    ) + '<p in:fly out:show>a</p>{#each a as b (b)}<p animate:flip>a</p>{/each}',
  ],
  [
    'what the window knows',
    script("window.innerWidth;\ntypeof window === 'undefined';\nlet top = 1;\nshow(top);"),
  ],
  ['a head that is written out', '<svelte:head><title>Pitchkin</title></svelte:head>'],
  ['a file that is written here', script("import('virtual:catalog/en-XA');\nimport('./a.ts');")],
  [
    'the search of the page',
    page("const a = page.url.searchParams.get('a');\nconst b = page.params.id;"),
  ],
];

describe('ui-lint', () => {
  it.each(REFUSED)('refuses %s', (_, source, line, word) => {
    const problems = uiProblems('apps/web/src/x.svelte', source);
    const [found = '', ...others] = problems.filter(
      (problem) => problem.startsWith(`apps/web/src/x.svelte:${line}: `) && problem.includes(word),
    );
    expect(found, problems.join('\n')).not.toBe('');
    expect(others).toEqual([]);
  });

  it.each(PASSED)('passes %s', (_, source) => {
    expect(uiProblems('apps/web/src/x.svelte', source)).toEqual([]);
  });

  it.each(TRIED)('has an answer to %s', (_, source, answer) => {
    const problems = uiProblems('apps/web/src/x.svelte', source);
    if (typeof answer === 'string') expect(problems.join('\n')).toContain(answer);
    else expect(problems).toEqual([]);
  });

  it.each(CLOSED)('refuses by hand: %s', (_, source, word) => {
    expect(uiProblems('apps/web/src/x.svelte', source).join('\n')).toContain(word);
  });

  it.each(EVERYDAY)('passes %s', (_, source) => {
    expect(uiProblems('apps/web/src/x.svelte', source)).toEqual([]);
  });

  it.each(AROUND)('refuses on the way round: %s', (_, source, word) => {
    expect(uiProblems('apps/web/src/x.svelte', source).join('\n')).toContain(word);
  });

  it.each(LOADED)('refuses in a file of a route: %s', (_, source) => {
    for (const path of ['routes/you/+page.ts', 'routes/+layout.ts', 'hooks.client.ts'])
      expect(uiProblems(`apps/web/src/${path}`, source).join('\n'), path).toContain('.hash');
  });

  it('passes the parts of the address that hold no secret in a file of a route', () => {
    const source =
      "export const load = ({ url, params }) => x(url.pathname, url.searchParams.get('a'), params.id);";
    expect(uiProblems('apps/web/src/routes/+page.ts', source)).toEqual([]);
  });

  it('lets a file on the list use what the list says, and nothing else', () => {
    const path = 'apps/web/src/x.svelte';
    const list = { [path]: { uses: ['bind:this', 'document.title'], why: 'a test' } };
    const source = `${script('document.title;')}<div bind:this={el}></div>`;
    expect(uiProblems(path, source)).toHaveLength(2);
    expect(uiProblems(path, source, list)).toEqual([]);
    expect(uiProblems(path, `${source}<p use:a>a</p>`, list)).toEqual([
      expect.stringContaining('use:'),
    ]);
    expect(uiProblems(path, script('document.title;'), list)).toEqual([
      `${path}: BY_HAND lets it use bind:this, which it does not`,
    ]);
    // One member of the document is not the others.
    for (const other of ['document.write(name)', 'document.body[k] = name', 'x(document)'])
      expect(uiProblems(path, `${source}{${other}}`, list), other).not.toEqual([]);
    // No list makes HTML out of a text.
    expect(uiProblems(path, `${source}{@html a}`, list)).toHaveLength(1);
  });

  it('gives each file on the list a reason', () => {
    for (const [path, { uses, why }] of Object.entries(BY_HAND)) {
      expect(path).toMatch(/^apps\/web\/src\/.+\.(?:svelte|ts)$/);
      expect(uses.length, path).toBeGreaterThan(0);
      expect(uses, path).not.toContain('document');
      expect(why.length, path).toBeGreaterThan(10);
    }
  });

  it('refuses a file of a kind that it does not read', () => {
    const root = mkdtempSync(join(tmpdir(), 'pitchkin sources '));
    try {
      const add = (name: string): void => {
        const path = join(root, 'apps', 'web', 'src', name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '');
      };
      for (const name of ['app.html', 'app.css', 'lib/i18n/messages/pt-BR.json', 'a.ts']) add(name);
      expect(appProblems(root)).toEqual([]);
      const others = ['a.js', 'b.svelte.js', 'c.mjs', 'd.html', 'e.json', 'lib/f.css', 'g.tsx'];
      others.forEach(add);
      expect(appProblems(root)).toHaveLength(others.length);
      expect(appProblems(root).join()).toContain('apps/web/src/a.js: is not a kind of file');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
