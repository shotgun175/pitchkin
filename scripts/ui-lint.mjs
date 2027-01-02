// The interface lint: what a person typed is only ever shown as text. Svelte sees to that as long as it
// writes the page, so the app's sources touch the page through Svelte alone: no document, no element, no
// address and no style by hand. The few files that must are in BY_HAND, each with what it uses and why. The
// lint reads the syntax tree that Svelte itself makes, so a comment or a text that only names such a thing
// passes.
//
// An attribute whose value may matter needs a reason on the line above its element, which names it:
//   <!-- ui-lint href: a path made of a group id -->
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';
import { below, everything, isNode, readTree } from './lib/svelte-tree.mjs';

/** @typedef {import('./lib/svelte-tree.mjs').Node} Node */

/**
 * Takes a problem. The name is what a file in BY_HAND would have to be allowed.
 *
 * @typedef {(node: Node, message: string, name?: string) => void} Refuse
 */

/**
 * The files that touch the page by hand: what each may use, by the name in the message, and why. An entry
 * that a file does not use fails.
 *
 * @type {Record<string, { uses: string[], why: string }>}
 */
export const BY_HAND = {
  'apps/web/src/hooks.client.ts': {
    uses: ['goto'],
    why: 'goes to the path of a link of ours that was opened in the same tab, which links.ts has read by its shape, or to that of a notice, which the service worker makes from none of its message',
  },
  'apps/web/src/lib/app/links.ts': {
    uses: ['location', 'history'],
    why: 'takes the secret of a link out of the address before anything else can read it there',
  },
  'apps/web/src/lib/app/page.ts': {
    uses: [
      'location',
      'history',
      'activeElement',
      'document.activeElement',
      'document.body',
      'document.documentElement',
      'document.visibilityState',
      'document.addEventListener',
      'document.querySelector',
      'document.querySelectorAll',
    ],
    why: 'loads the page again or goes to the start of the app, and hears when it is hidden or seen; it compares the path with that of a notice, gives the focus to the heading of a new screen, also when what had it went off the page, or to the field that something is wrong with, goes back by one entry, reads the addresses of the files of the app from its head, and marks a page that is put away, so that it is covered when it comes back, with the focus where it was',
  },
  'apps/web/src/lib/app/theme.ts': {
    uses: ['document.documentElement', 'document.querySelectorAll'],
    why: 'marks the page with the look that somebody chose, light or dark, and gives the bar of the browser its color, which is one of the tokens',
  },
  'apps/web/src/lib/app/typing.ts': {
    uses: ['document.documentElement'],
    why: 'sees that a form into which somebody typed has left the page; it changes nothing there',
  },
  'apps/web/src/lib/i18n/catalog-plugin.ts': {
    uses: ['node:'],
    why: 'runs in the build, where it reads the messages, and never on a phone',
  },
  'apps/web/src/lib/i18n/index.svelte.ts': {
    uses: ['document.documentElement'],
    why: 'sets the language of the page, which is one of LOCALES, and its direction',
  },
  'apps/web/src/lib/ui/Sheet.svelte': {
    uses: ['bind:this', 'document.activeElement', 'activeElement'],
    why: 'opens and closes its own <dialog>, for which Svelte has no attribute, and gives the focus back',
  },
  'apps/web/src/service-worker-kill.ts': {
    uses: ['navigate'],
    why: 'loads the open pages again at the address that they have, without the secret of a link',
  },
  'apps/web/src/service-worker.ts': {
    uses: ['location', 'openWindow'],
    why: 'compares the origin of a request with its own, and opens the app at the path of a notice that was tapped, which it makes from none of the message',
  },
};

/** The files of the app that are not code. Anything else but .svelte and .ts would go unread. */
const NOT_CODE = /^(?:app\.html|app\.css|lib\/i18n\/messages\/[A-Za-z-]+\.json)$/;

/** What turns a text into HTML, as a property, as the text of its name, or as an attribute. */
const HTML_NAMES = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'srcdoc']);
const HTML_ATTRIBUTES = new Set([...HTML_NAMES].map((name) => name.toLowerCase()));
const TIMERS = new Set(['setTimeout', 'setInterval']);
const WRITING_BINDINGS = new Set(['innerText', 'textContent', 'innerHTML']);

/** @param {string} names @returns {Set<string>} */
const words = (names) => new Set(names.trim().split(/\s+/));

/** Names that lead to the page, whatever they are a property of. */
const PAGE_NAMES = words(`
  document ownerDocument defaultView contentDocument contentWindow activeElement
  trustedTypes createPolicy DOMParser parseFromString createContextualFragment setHTML setHTMLUnsafe parseHTMLUnsafe
  setAttribute setAttributeNS setAttributeNode setAttributeNodeNS toggleAttribute createAttribute setNamedItem
  setNamedItemNS classList attributeStyleMap CSSStyleSheet styleSheets adoptedStyleSheets insertRule replaceSync
  attributes getAttributeNode setProperty animate KeyframeEffect Worker SharedWorker importScripts openWindow navigate Reflect constructor
`);
/** Names of the window that other things have too: refused as they stand, or as a property of the window. */
const WINDOW_NAMES = words('location history navigation open');
const WINDOWS = words('window globalThis self top parent frames');
/** Properties that no code sets: an address, a name that scripts find, or a look. */
const NOT_SET = words('href src srcset className id style cssText action formAction poster');
/** How code names the element that an event is about. */
const EVENT_ELEMENTS = words('currentTarget target srcElement');
/** What Object does to an object that it is given. */
const OBJECT_WRITERS = words('assign defineProperty defineProperties setPrototypeOf');

/** What the app takes from Svelte: nothing that makes HTML from a text or starts a component by hand. */
const SVELTE_NAMES = words(`
  onMount onDestroy tick untrack flushSync settled getContext setContext hasContext getAllContexts createContext
  getAbortSignal fork
`);
const SVELTE_MODULES = words(
  'svelte svelte/reactivity svelte/transition svelte/animate svelte/easing svelte/motion',
);
const MOVES = words('svelte/transition svelte/animate');
const PAGE_MODULES = new Set(['$app/state', '$app/navigation']);
/** What goes to another page: its name, and which argument is the address. */
const GOES = new Map([
  ['goto', 0],
  ['pushState', 0],
  ['replaceState', 0],
  ['preloadData', 0],
  ['preloadCode', 0],
  ['redirect', 1],
]);
const URL_PARTS = words('pathname search searchParams');
/** The files that SvelteKit gives the address to. */
const GETS_URL = /\/(?:\+|hooks\.)[^/]*$/;
const HASH_MESSAGE =
  "the page's address may hold the secret of a link in its .hash; only its pathname, search and searchParams are read";

/** Attributes that may have a value without a reason: none is an address, a look or a name to find. */
const PLAIN = new RegExp(
  `^(?:aria-[a-z]+|data-[a-z0-9-]+|on[a-z]+|${[
    ...words(`
      accept alt autocapitalize autocomplete autocorrect checked cols colspan d datetime dir disabled enterkeyhint
      for height hidden inert inputmode label lang max maxlength min minlength multiple open pattern placeholder
      readonly required role rows rowspan selected spellcheck step tabindex title type value viewbox width
    `),
  ].join('|')})$`,
);
/** What a component may be given only with a reason. Its own elements are held to the rules above. */
const FIXED = words('href src srcset class id formaction poster xlink:href');
const BINDINGS = words(`
  value checked group open files indeterminate clientWidth clientHeight offsetWidth offsetHeight contentRect
  contentBoxSize borderBoxSize devicePixelContentBoxSize innerWidth innerHeight outerWidth outerHeight scrollX
  scrollY online devicePixelRatio visibilityState fullscreenElement
`);
/** Elements that run, load or show something else than the app. */
const NO_ELEMENTS = words('script style iframe frame object embed base');
/** Components take what they are given and hold their own elements to these rules. */
const COMPONENTS = words('Component SvelteComponent SvelteSelf SvelteBoundary');
const HEAD_PARTS = words('Fragment RegularElement TitleElement Text Comment Attribute');

const WHY =
  'write it out, or name it on the line above the element with why no text of a person gets in: <!-- ui-lint href: reason -->';
const REASON = /^\s*ui-lint ([\w:-]+(?: [\w:-]+)*):\s*\S/;
/**
 * Gives the name of an identifier, or of the property of an object, whether written as a.b or a['b'].
 *
 * @param {unknown} node The node.
 * @returns {string} The name, or nothing when it has none.
 */
function nameOf(node) {
  if (!isNode(node)) return '';
  if (node.type === 'Identifier') return String(node['name']);
  if (node.type !== 'MemberExpression') return '';
  const property = node['property'];
  if (!isNode(property)) return '';
  if (node['computed'] !== true) return String(property['name'] ?? '');
  return fixedText(property) ?? '';
}

/**
 * Reads a text that is written here, also in pieces.
 *
 * @param {unknown} node The value.
 * @returns {string | null} The text, or null when a part of it is not known here.
 */
function fixedText(node) {
  const value = bare(node);
  if (!isNode(value)) return null;
  if (value.type === 'Literal') return String(value['value']);
  if (value.type === 'BinaryExpression' && value['operator'] === '+') {
    const [left, right] = [fixedText(value['left']), fixedText(value['right'])];
    return left === null || right === null ? null : left + right;
  }
  if (value.type !== 'TemplateLiteral') return null;
  const quasis = /** @type {{ value: { cooked: string } }[]} */ (value['quasis']);
  const parts = /** @type {unknown[]} */ (value['expressions']).map(fixedText);
  return parts.includes(null)
    ? null
    : quasis.map((quasi, index) => quasi.value.cooked + (parts[index] ?? '')).join('');
}

/**
 * Takes off what leaves a value as it is: types, parentheses, optional chains and Svelte's $derived.
 *
 * @param {unknown} node The node.
 * @returns {unknown} What is inside.
 */
function bare(node) {
  let inner = node;
  while (isNode(inner)) {
    if (/^(?:TS\w+Expression|ChainExpression|ParenthesizedExpression)$/.test(inner.type))
      inner = inner['expression'];
    else if (inner.type === 'CallExpression' && nameOf(inner['callee']) === '$derived')
      inner = /** @type {unknown[]} */ (inner['arguments'])[0];
    else break;
  }
  return inner;
}

/**
 * Says whether a value is a text that is written or put together here.
 *
 * @param {unknown} node The value.
 * @returns {boolean} True for a text.
 */
function isText(node) {
  const value = bare(node);
  if (!isNode(value)) return false;
  if (value.type === 'Literal') return typeof value['value'] === 'string';
  if (value.type === 'BinaryExpression') return isText(value['left']) || isText(value['right']);
  return value.type === 'TemplateLiteral';
}

/**
 * Lists what a file imports by name, or passes on from another file.
 *
 * @param {Node[]} nodes The nodes of the file.
 * @returns {{ node: Node, from: string, name: string, local: string }[]} Each import: its module, the name
 *   there, * for all of it, and the name here.
 */
function importsOf(nodes) {
  return nodes.flatMap((node) => {
    if (!/^(?:Import|ExportNamed|ExportAll)Declaration$/.test(node.type)) return [];
    if (!isNode(node['source']) || node['importKind'] === 'type' || node['exportKind'] === 'type')
      return [];
    const from = String(node['source']['value']);
    const parts = /** @type {Node[]} */ (node['specifiers'] ?? []);
    if (parts.length === 0)
      return [{ node, from, name: node.type === 'ExportAllDeclaration' ? '*' : '', local: '' }];
    return parts
      .filter((part) => part['importKind'] !== 'type' && part['exportKind'] !== 'type')
      .map((part) => {
        const isExport = part.type === 'ExportSpecifier';
        const there = nameOf(isExport ? part['local'] : part['imported']);
        const name = part.type === 'ImportNamespaceSpecifier' ? '*' : there || 'default';
        return { node, from, name, local: isExport ? '' : nameOf(part['local']) };
      });
  });
}

/**
 * Checks what a file takes from Svelte and SvelteKit.
 *
 * @param {ReturnType<typeof importsOf>} imports Its imports.
 * @param {Refuse} refuse Takes a problem.
 */
function checkImports(imports, refuse) {
  for (const { node, from, name } of imports) {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(from) && !from.startsWith('virtual:'))
      refuse(node, `${from} is not a file of the app`, from.startsWith('node:') ? 'node:' : '');
    if (from === '$app/stores') refuse(node, `$app/stores is the old $app/state; ${HASH_MESSAGE}`);
    if (PAGE_MODULES.has(from) && name === '*')
      refuse(node, `${from} is imported by name, so that this lint sees what is used`);
    if (from !== 'svelte' && !from.startsWith('svelte/')) continue;
    if (!SVELTE_MODULES.has(from)) refuse(node, `${from} is not for the app`);
    else if (from === 'svelte' && name !== '' && !SVELTE_NAMES.has(name))
      refuse(
        node,
        `${name === '*' ? 'all' : name} of svelte is not for the app: it may pass by Svelte`,
      );
  }
}

/**
 * Says whether an address is written here, or made by SvelteKit's resolve() from a route that is.
 *
 * @param {unknown} node The address.
 * @param {ReadonlySet<string>} resolvers The names of resolve() in the file.
 * @returns {boolean} True when it cannot lead out of the app.
 */
function isRoute(node, resolvers) {
  const value = bare(node);
  if (!isNode(value)) return false;
  if (value.type === 'CallExpression')
    return (
      isNode(value['callee']) &&
      value['callee'].type === 'Identifier' &&
      resolvers.has(nameOf(value['callee'])) &&
      isRoute(/** @type {unknown[]} */ (value['arguments'])[0], new Set())
    );
  return /^\/(?![/\\])/.test(fixedText(value) ?? '');
}

/**
 * Checks the code of a file, that in its markup included.
 *
 * @param {Node[]} nodes The nodes of the file.
 * @param {Map<Node, Node>} parents The node above each node.
 * @param {boolean} getsUrl Whether SvelteKit gives this file the address.
 * @param {Refuse} refuse Takes a problem.
 */
function checkCode(nodes, parents, getsUrl, refuse) {
  const imports = importsOf(nodes);
  checkImports(imports, refuse);
  /** @param {string} module @returns {Map<string, string>} The names here, with the names there. */
  const localsOf = (module) =>
    new Map(imports.filter(({ from }) => from === module).map(({ local, name }) => [local, name]));
  const resolvers = new Set(
    [...localsOf('$app/paths')].filter(([, name]) => name === 'resolve').map(([local]) => local),
  );
  const goes = new Map(
    [...localsOf('$app/navigation'), ...localsOf('@sveltejs/kit')].filter(([, name]) =>
      GOES.has(name),
    ),
  );
  const pages = localsOf('$app/state');
  const importsPage = imports.some(({ from }) => PAGE_MODULES.has(from));
  const readsPage = importsPage || getsUrl;
  const moves = new Set(imports.filter(({ from }) => MOVES.has(from)).map(({ local }) => local));
  const declared = declaredNames(nodes);

  /** Gives the node above, past what leaves a value as it is. @param {Node} node @returns {Node | undefined} */
  const above = (node) => {
    let at = parents.get(node);
    while (at !== undefined && bare(at) !== at) at = parents.get(at);
    return at;
  };
  /** @param {Node} node @param {string} name */
  const refusePage = (node, name) =>
    refuse(
      node,
      `${name} touches the page by hand, which only the files in BY_HAND of scripts/ui-lint.mjs do`,
      name,
    );
  /** Says whether an address is only asked for a part that holds no secret. @param {Node} node */
  const isAskedForPart = (node) => {
    const parent = above(node);
    return (
      parent?.type === 'MemberExpression' &&
      bare(parent['object']) === node &&
      URL_PARTS.has(nameOf(parent))
    );
  };

  for (const node of nodes) {
    const name = nameOf(node);
    const parent = above(node);
    switch (node.type) {
      case 'Identifier': {
        if (!isReference(node, parents.get(node))) break;
        if (name === 'eval') refuse(node, 'eval turns a text into code');
        if (name === 'Function') refuse(node, 'Function turns a text into code');
        const isObject = parent?.type === 'MemberExpression' && bare(parent['object']) === node;
        // An entry in BY_HAND names one member of the document, not all of it.
        const member = isObject && name === 'document' ? nameOf(parent) : '';
        if (/^write(?:ln)?$/.test(member)) break;
        if (PAGE_NAMES.has(name) || name === 'location')
          refusePage(node, member === '' ? name : `${name}.${member}`);
        else if (WINDOW_NAMES.has(name) && !declared.has(name)) refusePage(node, name);
        if (
          WINDOWS.has(name) &&
          !declared.has(name) &&
          !isObject &&
          parent?.['operator'] !== 'typeof'
        )
          refuse(node, `${name} is only used for a property that is named, not given on`);
        if (getsUrl && !importsPage && name === 'url' && !isAskedForPart(node)) {
          const holder = parents.get(node);
          const isTaken =
            holder?.type === 'Property' && parents.get(holder)?.type === 'ObjectPattern';
          if (!isTaken) refuse(node, HASH_MESSAGE);
        }
        if (pages.has(name) && !isObject) refuse(node, HASH_MESSAGE);
        if (name === 'Object' && !isObject) refusePage(node, name);
        const goesTo = goes.get(name);
        if (goesTo === undefined) break;
        const at = GOES.get(goesTo) ?? 0;
        const address = /** @type {unknown[]} */ (parent?.['arguments'] ?? [])[at];
        const isHere = /^(?:push|replace)State$/.test(goesTo) && fixedText(address) === '';
        if (
          parent?.type !== 'CallExpression' ||
          bare(parent['callee']) !== node ||
          !(isHere || isRoute(address, resolvers))
        )
          refuse(node, `${goesTo} takes a route that is written here, or resolve() of one`, goesTo);
        break;
      }
      case 'MemberExpression': {
        const object = nameOf(bare(node['object']));
        if (HTML_NAMES.has(name)) refuse(node, `${name} turns a text into HTML`);
        if (/^write(?:ln)?$/.test(name) && /document$/i.test(object))
          refuse(node, 'document.write turns a text into HTML');
        if (name === 'eval' || name === 'Function') refuse(node, `${name} turns a text into code`);
        if (PAGE_NAMES.has(name) || name === 'location') refusePage(node, name);
        if (name === 'style')
          refuse(node, '.style changes a look by hand; a class or style: does that', '.style');
        // An event has the window as its view.
        if (object === 'view' && WINDOW_NAMES.has(name)) refusePage(node, name);
        if (/^(?:hash|href)$/.test(name) && isNamedUrl(node['object'])) refuse(node, HASH_MESSAGE);
        if (WINDOWS.has(object)) {
          const isObject = parent?.type === 'MemberExpression' && bare(parent['object']) === node;
          if (WINDOWS.has(name) && !isObject)
            refuse(node, `${name} is only used for a property that is named, not given on`);
          if (WINDOW_NAMES.has(name)) refusePage(node, name);
          if (name === '') refuse(node, `${object}[...] with a name that is not written here`);
        }
        if (object === 'Object' && OBJECT_WRITERS.has(name) && !writesNew(node, parent))
          refusePage(node, `Object.${name}`);
        if (readsPage && name === 'url' && !isAskedForPart(node)) refuse(node, HASH_MESSAGE);
        break;
      }
      case 'AssignmentExpression':
      case 'ForOfStatement':
      case 'ForInStatement':
      case 'UpdateExpression':
        for (const target of targetsOf(node['left'] ?? node['argument']))
          checkTarget(target, refuse);
        break;
      case 'Property': {
        const key = isNode(node['key']) ? node['key'] : undefined;
        const isPattern = parents.get(node)?.type === 'ObjectPattern';
        const text =
          node['computed'] === true ? fixedText(key) : key && (nameOf(key) || fixedText(key));
        if (!key || !text) break;
        if (key.type !== 'Literal' && HTML_NAMES.has(text))
          refuse(key, `${text} turns a text into HTML`);
        if (
          isPattern &&
          (PAGE_NAMES.has(text) || WINDOW_NAMES.has(text)) &&
          takesFromWindow(node, parents, text)
        )
          refusePage(key, text);
        if (isPattern && text === 'style')
          refuse(key, '.style changes a look by hand; a class or style: does that', '.style');
        if (!isPattern) break;
        // Under its own name each use of the address is checked.
        const keepsName = !importsPage && nameOf(node['value']) === 'url';
        if (readsPage && (text === 'hash' || (text === 'url' && !keepsName)))
          refuse(key, HASH_MESSAGE);
        else if (/^(?:hash|href)$/.test(text) && isNamedUrl(ownerOf(node, parents)))
          refuse(key, HASH_MESSAGE);
        break;
      }
      case 'TransitionDirective':
      case 'AnimateDirective':
        if (!moves.has(String(node['name'])))
          refuse(
            node,
            `${wordOf(node)}${node['name']} gives an element to code; take a movement of svelte/transition or svelte/animate`,
            wordOf(node),
          );
        break;
      case 'Literal':
        if (typeof node['value'] === 'string' && HTML_NAMES.has(node['value']))
          refuse(node, `${node['value']} turns a text into HTML`);
        break;
      case 'ImportExpression': {
        const from = fixedText(node['source']);
        if (from === null) refuse(node, 'import() takes a file that is written here');
        else checkImports([{ node, from, name: '*', local: '' }], refuse);
        break;
      }
      case 'NewExpression':
      case 'CallExpression': {
        const callee = nameOf(bare(node['callee']));
        const [first] = /** @type {unknown[]} */ (node['arguments']);
        if (TIMERS.has(callee) && isText(first))
          refuse(node, `${callee} with a text runs it as code`);
        break;
      }
    }
  }
}

/** Says whether a value is what a file calls url. @param {unknown} node @returns {boolean} */
function isNamedUrl(node) {
  const value = bare(node);
  return isNode(value) && value.type === 'Identifier' && nameOf(value) === 'url';
}

/** Gives the word before the name of a movement. @param {Node} node @returns {string} */
function wordOf(node) {
  if (node.type === 'AnimateDirective') return 'animate:';
  if (node['intro'] === true && node['outro'] === true) return 'transition:';
  return node['intro'] === true ? 'in:' : 'out:';
}

/**
 * Says whether an identifier is used as a value here, and is not only the name of a property.
 *
 * @param {Node} node The identifier.
 * @param {Node | undefined} parent The node right above.
 * @returns {boolean} True for a value, or for something declared here.
 */
function isReference(node, parent) {
  if (parent === undefined) return true;
  if (/^(?:Import|Export)\w*Specifier$/.test(parent.type)) return false;
  if (parent.type === 'MemberExpression')
    return parent['object'] === node || parent['computed'] === true;
  if (/^(?:Property|PropertyDefinition|MethodDefinition)$/.test(parent.type))
    return parent['value'] === node || parent['computed'] === true;
  return !/^(?:LabeledStatement|BreakStatement|ContinueStatement|MetaProperty)$/.test(parent.type);
}

/**
 * Finds the names that a file gives to things of its own.
 *
 * @param {Node[]} nodes The nodes of the file.
 * @returns {Set<string>} The names.
 */
function declaredNames(nodes) {
  /** @type {Set<string>} */
  const names = new Set();
  /** @param {unknown} pattern */
  const take = (pattern) => {
    if (!isNode(pattern)) return;
    if (pattern.type === 'Identifier') names.add(nameOf(pattern));
    else if (pattern.type === 'AssignmentPattern') take(pattern['left']);
    else if (pattern.type === 'RestElement') take(pattern['argument']);
    else if (pattern.type === 'Property') take(pattern['value']);
    else if (pattern.type === 'ArrayPattern') [pattern['elements']].flat().forEach(take);
    else if (pattern.type === 'ObjectPattern') [pattern['properties']].flat().forEach(take);
  };
  for (const node of nodes) {
    if (/Specifier$/.test(node.type)) take(node['local']);
    if (/^(?:VariableDeclarator|FunctionDeclaration|ClassDeclaration)$/.test(node.type))
      take(node['id']);
    if (/Function/.test(node.type)) [node['params']].flat().forEach(take);
    if (node.type === 'EachBlock') take(node['context']);
    if (node.type === 'SnippetBlock') [node['parameters']].flat().forEach(take);
  }
  return names;
}

/**
 * Says whether a pattern such as { document } takes a name of the page out of an object. A name that
 * other things have too counts only when the object is the window.
 *
 * @param {Node} property The property of the pattern.
 * @param {Map<Node, Node>} parents The node above each node.
 * @param {string} name Its name.
 * @returns {boolean} True when it does.
 */
function takesFromWindow(property, parents, name) {
  if (!WINDOW_NAMES.has(name) || name === 'location') return true;
  return WINDOWS.has(nameOf(ownerOf(property, parents)));
}

/**
 * Finds what a pattern takes its properties out of.
 *
 * @param {Node} property A property of the pattern.
 * @param {Map<Node, Node>} parents The node above each node.
 * @returns {unknown} The value, or nothing.
 */
function ownerOf(property, parents) {
  const pattern = parents.get(property);
  const owner = pattern && parents.get(pattern);
  return bare(owner?.['init'] ?? owner?.['right']);
}

/**
 * Says whether a call such as Object.assign({}, a) writes to an object that is made right there.
 *
 * @param {Node} member The function.
 * @param {Node | undefined} call The node above.
 * @returns {boolean} True when nothing else is changed.
 */
function writesNew(member, call) {
  if (call?.type !== 'CallExpression' || bare(call['callee']) !== member) return false;
  const target = bare(/** @type {unknown[]} */ (call['arguments'])[0]);
  return isNode(target) && target.type === 'ObjectExpression';
}

/**
 * Lists the properties that an assignment writes, also those inside a pattern.
 *
 * @param {unknown} left What stands on its left.
 * @returns {Node[]} The properties.
 */
function targetsOf(left) {
  const target = bare(left);
  if (!isNode(target)) return [];
  if (target.type === 'MemberExpression') return [target];
  if (target.type === 'AssignmentPattern') return targetsOf(target['left']);
  if (target.type === 'RestElement') return targetsOf(target['argument']);
  if (target.type === 'Property') return targetsOf(target['value']);
  return [target['elements'] ?? target['properties'] ?? []].flat().flatMap(targetsOf);
}

/**
 * Checks a property that is written.
 *
 * @param {Node} target The property.
 * @param {Refuse} refuse Takes a problem.
 */
function checkTarget(target, refuse) {
  const element = nameOf(bare(target['object']));
  if (nameOf(target) === '' && EVENT_ELEMENTS.has(element))
    refuse(target, `${element}[...] is set by a name that is not written here`);
  for (let at = /** @type {unknown} */ (target); isNode(at); at = bare(at['object'])) {
    if (at.type !== 'MemberExpression') return;
    const name = nameOf(at);
    if (name === 'style' || (at === target && NOT_SET.has(name))) {
      refuse(target, `.${name} is set by hand; an attribute in the markup does that`, `.${name}`);
      return;
    }
  }
}

/**
 * Finds the names that hold an id which Svelte made.
 *
 * @param {Node[]} nodes The nodes of the file.
 * @returns {Set<string>} The names.
 */
function madeIds(nodes) {
  return new Set(
    nodes
      .filter((node) => {
        const made = bare(node['init']);
        if (node.type !== 'VariableDeclarator' || !isNode(made)) return false;
        const callee = bare(made['callee']);
        return isNode(callee) && nameOf(callee) === 'id' && nameOf(callee['object']) === '$props';
      })
      .map((node) => nameOf(node['id'])),
  );
}

/**
 * Checks one element and its attributes.
 *
 * @param {Node} element The element, or a component.
 * @param {ReadonlySet<string>} reasons The attributes that a reason on the line above names.
 * @param {{ ids: ReadonlySet<string>, resolvers: ReadonlySet<string> }} safe The names that hold an id made
 *   by Svelte, and those of SvelteKit's resolve().
 * @param {Refuse} refuse Takes a problem.
 */
function checkElement(element, reasons, safe, refuse) {
  const isComponent = COMPONENTS.has(element.type);
  const tag = element['tag'];
  if (element.type === 'SvelteElement' && isNode(tag) && tag.type !== 'Literal')
    refuse(element, '<svelte:element> takes a tag that is written here');
  const own = element.type === 'SvelteElement' ? (fixedText(tag) ?? String(tag)) : element['name'];
  if (!isComponent && NO_ELEMENTS.has(String(own).toLowerCase()))
    refuse(element, `<${own}> runs or loads something else than the app`);
  if (
    element.type === 'SvelteHead' &&
    everything(/** @type {Node} */ (element['fragment'])).some(({ type }) => !HEAD_PARTS.has(type))
  )
    refuse(element, '<svelte:head> holds only what is written out');

  const unused = new Set(reasons);
  /** Says whether the reason names an attribute that needs one. @param {string} name @returns {boolean} */
  const isExcused = (name) => unused.delete(name) || reasons.has(name);
  for (const attribute of /** @type {Node[]} */ (element['attributes'])) {
    const name = String(attribute['name'] ?? '');
    const lower = name.toLowerCase();
    const value = attribute['value'];
    const values = [value]
      .flat()
      .filter(isNode)
      .filter((part) => part.type === 'ExpressionTag');
    // A short form, such as style:width, stands for a value of that name.
    const hasValue = values.length > 0 || (attribute.type === 'StyleDirective' && value === true);
    const isFixed = Array.isArray(value) && !hasValue;
    if (attribute.type === 'SpreadAttribute' && !isComponent)
      refuse(attribute, 'a spread on an element may set any attribute; name each one');
    if (attribute.type === 'UseDirective' || attribute.type === 'AttachTag') {
      const what = attribute.type === 'UseDirective' ? 'use:' : '{@attach}';
      refuse(
        attribute,
        `${what} gives an element to code, which only the files in BY_HAND do`,
        what,
      );
    }
    if (attribute.type === 'BindDirective') {
      if (WRITING_BINDINGS.has(name)) refuse(attribute, `bind:${name} writes a text into the page`);
      else if (name === 'this' || (!isComponent && !BINDINGS.has(name)))
        refuse(
          attribute,
          `bind:${name} gives an element to code, which only the files in BY_HAND do`,
          `bind:${name}`,
        );
    }
    if (attribute.type === 'StyleDirective' && hasValue && !isExcused(`style:${name}`))
      refuse(attribute, `style:${name} has a value; ${WHY}`);
    if (attribute.type !== 'Attribute') continue;
    if (lower === 'http-equiv' && !isComponent)
      refuse(attribute, 'a <meta http-equiv> may send the page elsewhere or change its policy');
    const isSafe = values.every((part) => {
      const inner = bare(part['expression']);
      if (lower === 'id')
        return isNode(inner) && inner.type === 'Identifier' && safe.ids.has(nameOf(inner));
      return (
        lower === 'href' &&
        value !== null &&
        !Array.isArray(value) &&
        isRoute(inner, safe.resolvers)
      );
    });
    if (lower === 'style')
      refuse(
        attribute,
        'a style= attribute is refused by the content policy; use a class or style:',
      );
    else if (HTML_ATTRIBUTES.has(lower)) refuse(attribute, `${name} turns a text into HTML`);
    else if (/^on/i.test(name) && isFixed && !isComponent)
      refuse(attribute, `${name} with a text is code that the content policy refuses`);
    else if (hasValue && (isComponent ? FIXED.has(lower) : !PLAIN.test(lower)))
      if (!isSafe && !isExcused(name)) refuse(attribute, `${name} has a value; ${WHY}`);
  }
  for (const name of unused) refuse(element, `the reason names ${name}, which needs none here`);
}

/**
 * Checks one file.
 *
 * @param {string} path Its path, for the messages.
 * @param {string} source Its text.
 * @param {typeof BY_HAND} [byHand] The files that touch the page by hand, for a test.
 * @returns {string[]} Problems, by line.
 */
export function uiProblems(path, source, byHand = BY_HAND) {
  const tree = readTree(path, source);
  if ('problem' in tree) return [tree.problem];
  const { root, lineOf } = tree;
  const nodes = everything(root);
  /** @type {Map<Node, Node>} */
  const parents = new Map();
  for (const node of nodes) for (const child of below(node)) parents.set(child, node);
  /** @type {Set<string>} */
  const problems = new Set();
  const allowed = byHand[path]?.uses ?? [];
  const unused = new Set(allowed);
  /** @type {Refuse} */
  const refuse = (node, message, name = '') => {
    unused.delete(name);
    if (!allowed.includes(name)) problems.add(`${path}:${lineOf(node.start)}: ${message}`);
  };

  const elements = nodes.filter((node) => Array.isArray(node['attributes']) && 'fragment' in node);
  /** @type {Map<Node, Set<string>>} */
  const reasons = new Map();
  for (const node of nodes) {
    const names = node.type === 'Comment' && REASON.exec(String(node['data']))?.[1];
    if (!names) continue;
    // It is for the first element after it, on the next line.
    const next = elements.find((element) => element.start > node.start);
    if (next && lineOf(next.start) === lineOf(node.end) + 1)
      reasons.set(next, new Set(names.split(' ')));
    else refuse(node, 'this reason is not on the line above an element');
  }
  const safe = {
    ids: madeIds(nodes),
    resolvers: new Set(
      importsOf(nodes)
        .filter(({ from, name }) => from === '$app/paths' && name === 'resolve')
        .map(({ local }) => local),
    ),
  };
  for (const node of nodes)
    if (node.type === 'HtmlTag') refuse(node, '{@html} turns a text into HTML');
  // The attributes of the script and the style of a component are Svelte's own, and it has no fragment there.
  for (const element of elements)
    checkElement(element, reasons.get(element) ?? new Set(), safe, refuse);
  checkCode(nodes, parents, GETS_URL.test(path), refuse);
  for (const name of unused)
    problems.add(`${path}: BY_HAND lets it use ${name}, which it does not`);
  return [...problems];
}

/**
 * Checks the sources of the app.
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
export function appProblems(root) {
  const folder = join(root, 'apps', 'web', 'src');
  const files = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(join(folder, '/').length))
    .map((path) => path.replaceAll('\\', '/'))
    .sort();
  if (files.length === 0) return ['apps/web/src: holds no sources, so nothing was checked'];
  return files.flatMap((path) => {
    const name = `apps/web/src/${path}`;
    if (/\.(?:svelte|ts)$/.test(path))
      return uiProblems(name, readFileSync(join(folder, path), 'utf8'));
    return NOT_CODE.test(path) ? [] : [`${name}: is not a kind of file that this lint reads`];
  });
}

if (isMain(import.meta.url)) report('ui-lint', appProblems(ownRoot()));
