// The language lint: every word that a person sees goes through the translation. In a component, and in
// what stands beside a route, it refuses each written text that is not known to be something else, and
// says so by where the text stands: a kind that the file compares or names in a type, a route, an
// attribute that holds no words, a call or an option of the browser. In the other files it refuses what reads like words. It also refuses a
// key that no text has, other arguments than the text takes, a text that nothing uses, and a number or a
// date that intl.ts does not write. The texts themselves are held to the rules of catalog-plugin.ts.
//
// Where it is wrong, the line above says why, for the statement or the element that begins there:
//   // i18n-lint words: the names of icons
//   // i18n-lint key: each kind of event has a text, and events.test.ts holds them to it
// A table or a function that its own type says gives a MessageKey needs none, unless its texts take arguments.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  argumentsOf,
  buildCatalogs,
  readMessages,
} from '../apps/web/src/lib/i18n/catalog-plugin.ts';
import { isMain, report } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';
import { below, everything, isNode, readTree } from './lib/svelte-tree.mjs';

/** @typedef {import('./lib/svelte-tree.mjs').Node} Node */

/** The app, and the one file in it that writes numbers. */
const APP = 'apps/web';
const NUMBERS = `${APP}/src/lib/i18n/intl.ts`;
const MESSAGES = 'src/lib/i18n/messages';
/** What intl.ts writes, which goes by the region of the phone. */
const FORMATTERS = new Set(['formatMoney', 'formatDay', 'formatWhen', 'formatCount']);
/** What the others may take from Intl: it writes nothing. */
const INTL = new Set(['Segmenter', 'Collator', 'PluralRules', 'getCanonicalLocales']);
/** What writes a number or a date the way of the browser, not the way of the app. */
const WRITERS = /^to(?:Locale(?:Date|Time)?String|Fixed|Precision)$/;
/** The files that name keys without showing them. */
const KEEPERS = new Set([NUMBERS, `${APP}/src/lib/i18n/catalog-plugin.ts`]);
/** The files that run when the app is built; no phone has their texts. */
const BUILDERS = new Set([
  `${APP}/src/lib/i18n/catalog-plugin.ts`,
  `${APP}/src/lib/i18n/pseudo.ts`,
  `${APP}/src/lib/ui/tokens.ts`,
]);
/** The files that hand a key on: the translation itself. */
const TRANSLATORS = new Set([
  `${APP}/src/lib/i18n/index.svelte.ts`,
  `${APP}/src/lib/ui/Msg.svelte`,
]);
/** Attributes whose text a person sees or hears. */
const LABELS = new Set([
  ...['aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext'],
  ...['aria-placeholder', 'aria-braillelabel', 'aria-brailleroledescription'],
  ...['title', 'placeholder', 'alt', 'label', 'abbr', 'summary'],
]);
/** @param {string} names @returns {Set<string>} */
const names = (names) => new Set(names.trim().split(/\s+/));
/** Props of our components, and options of the browser, that take a kind, an id or a route. */
const KIND_PROPS = names(`
  kind tone icon type id seed current href back autocomplete role inputmode enterkeyhint autocapitalize size
  method mode credentials cache redirect priority block inline behavior sensitivity
`);
/** Components whose name is a kind; that of the others is the name of a person or a group. */
const NAMED_KIND = new Set(['Icon', 'Field']);
/** What takes the name of an event, a key, a selector, an address or a message to other code. */
const FIRST_IS_NAME = names(`
  addEventListener removeEventListener on off dispatchEvent Event CustomEvent BroadcastChannel postMessage
  getItem removeItem get has set delete append getContext setContext hasContext querySelector querySelectorAll
  closest matches matchMedia getPropertyValue goto resolve pushState replaceState preloadData preloadCode
  fetch Request URL URLSearchParams digest request open startsWith endsWith includes indexOf split
`);
/** Those of them whose text has spaces and is still for the browser alone. */
const READS_SELECTOR = names('querySelector querySelectorAll closest matches matchMedia');
/** What takes only names. */
const ALL_ARE_NAMES = names('setItem Headers');
/** The one word that is the same in every language. */
const NAME = 'Pitchkin';
const LETTER = /\p{L}/u;
/** How a kind is written, and how a route, or the end of one or of an id. */
const KIND = /^[a-z][\w.-]*$/;
const ROUTE = /^[/#?&=.-]\S*$/;
/** The start of an id, before a value. */
const START = /^[a-z]\w*-$/;
/** How an option of the browser is written, also a method and the type of a file. */
const OPTION = /^(?:[a-z][\w./+-]*|[A-Z]+)$/;
/** Two words, a word beside a value, a word that begins a sentence, or one that is not English. */
const WORDS =
  /\p{L}{2,}[^]*\s[^]*\p{L}{2,}|^\s+\p{L}{2,}|\p{L}{2,}\s+$|^\p{Lu}\p{Ll}+$|[^\P{L}A-Za-z]/u;
const COMPARISONS = new Set(['===', '!==', '==', '!=', 'in']);
const REASON = /^\s*(?:\/\/|<!--) i18n-lint (words|key): (.*?)(?: -->)?$/;
/** What a reason on the line above may be for. */
const UNITS =
  /^(?:VariableDeclaration|ExpressionStatement|ReturnStatement|Property|ExpressionTag|Component|RegularElement|ExportNamedDeclaration|FunctionDeclaration)$/;

/**
 * Lists the texts that a value may be, or be put together from: both sides of a choice, for example.
 * What a call gives, and what it takes, is not among them.
 *
 * @param {unknown} value A node, several of them, or something else.
 * @returns {{ node: Node, text: string }[]} The texts.
 */
function textsOf(value) {
  if (Array.isArray(value)) return value.flatMap(textsOf);
  if (!isNode(value)) return [];
  /** @param {...string} names */
  const inside = (...names) => names.flatMap((name) => textsOf(value[name]));
  switch (value.type) {
    case 'Text':
      return [{ node: value, text: String(value['data']) }];
    case 'Literal':
      return typeof value['value'] === 'string' ? [{ node: value, text: value['value'] }] : [];
    case 'TemplateElement': {
      const { cooked } = /** @type {{ cooked: string }} */ (value['value']);
      return [{ node: value, text: cooked }];
    }
    case 'TemplateLiteral':
      return inside('quasis', 'expressions');
    case 'ConditionalExpression':
      return inside('consequent', 'alternate');
    case 'LogicalExpression':
      return value['operator'] === '&&' ? inside('right') : inside('left', 'right');
    case 'BinaryExpression':
      return value['operator'] === '+' ? inside('left', 'right') : [];
    case 'ExpressionTag':
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
      return inside('expression');
    default:
      return [];
  }
}

/** Gives the name or the text of a node, such as that of a in x.a and in x['a']. @param {unknown} node */
const nameOf = (node) =>
  isNode(node) && ['Identifier', 'Literal'].includes(node.type)
    ? String(node['name'] ?? node['value'])
    : '';

/** @param {unknown} node @param {string} name @returns {boolean} */
const isNamed = (node, name) => isNode(node) && node.type === 'Identifier' && node['name'] === name;

/**
 * Says whether a node is a property of an object by these names, as in a.b or a['b'].
 *
 * @param {unknown} node The node.
 * @param {string} object The name of the object.
 * @param {string} name The name of the property.
 * @returns {boolean} True when it is.
 */
function isProperty(node, object, name) {
  if (!isNode(node) || node.type !== 'MemberExpression' || !isNamed(node['object'], object))
    return false;
  const property = node['property'];
  return isNamed(property, name) || (isNode(property) && property['value'] === name);
}

/**
 * Lists the texts that a value can be, when each of them is written out.
 *
 * @param {unknown} value A node, or the value of an attribute.
 * @returns {string[] | null} The texts, or null when a part of the value is something else.
 */
function writtenOut(value) {
  if (Array.isArray(value)) return value.length === 1 ? writtenOut(value[0]) : null;
  if (!isNode(value)) return null;
  if (value.type === 'ExpressionTag') return writtenOut(value['expression']);
  if (value.type === 'ConditionalExpression') {
    const [one, other] = [writtenOut(value['consequent']), writtenOut(value['alternate'])];
    return one === null || other === null ? null : [...one, ...other];
  }
  if (value.type === 'TemplateLiteral' && below(value).length > 1) return null;
  return ['Text', 'Literal', 'TemplateLiteral'].includes(value.type)
    ? textsOf(value).map(({ text }) => text)
    : null;
}

/**
 * Lists the names in an object of arguments that is written out.
 *
 * @param {unknown} value The object, or nothing.
 * @returns {string | null} The names as argumentsOf() lists them, or null when they cannot be read here.
 */
function namesIn(value) {
  if (value === undefined) return '';
  const node = Array.isArray(value) ? value[0] : value;
  if (!isNode(node)) return null;
  if (node.type === 'ExpressionTag') return namesIn(node['expression']);
  if (node.type !== 'ObjectExpression') return null;
  const names = [];
  for (const property of /** @type {Node[]} */ (node['properties'])) {
    const key = property['key'];
    if (property.type !== 'Property' || property['computed'] === true || !isNode(key)) return null;
    names.push(String(key['name'] ?? key['value']));
  }
  return names.sort().join(', ');
}

/** Lists a node and what is below it, but not the code or the markup that it holds. @param {Node} node @returns {Node[]} */
const near = (node) => [
  node,
  ...below(node)
    .filter(({ type }) => type !== 'BlockStatement' && type !== 'Fragment')
    .flatMap(near),
];

/** Lists the texts in the types of a file, which everything() leaves out. @param {unknown} value @returns {string[]} */
function typeTexts(value) {
  if (Array.isArray(value)) return value.flatMap(typeTexts);
  if (!isNode(value)) return [];
  if (value.type === 'TSLiteralType') return textsOf(value['literal']).map(({ text }) => text);
  return Object.values(value).flatMap(typeTexts);
}

/** Types that hold others, of which the last is that of the values. */
const HOLDERS = names(
  'Record Partial Readonly Required Array ReadonlyArray Map ReadonlyMap Set Promise',
);

/**
 * Lists what the values of a type may be: those of a table for a table.
 *
 * @param {unknown} type The type.
 * @returns {Node[]} The types, without what holds them.
 */
function valueTypes(type) {
  if (!isNode(type)) return [];
  switch (type.type) {
    case 'TSTypeAnnotation':
    case 'TSParenthesizedType':
    case 'TSTypeOperator':
    case 'TSMappedType':
      return valueTypes(type['typeAnnotation']);
    case 'TSArrayType':
      return valueTypes(type['elementType']);
    case 'TSUnionType':
      return /** @type {unknown[]} */ (type['types']).flatMap(valueTypes);
    case 'TSTypeReference': {
      const given = type['typeArguments'] ?? type['typeParameters'];
      const params = isNode(given) ? /** @type {unknown[]} */ (given['params']) : [];
      return HOLDERS.has(nameOf(type['typeName'])) ? valueTypes(params.at(-1)) : [type];
    }
    default:
      return [type];
  }
}

/** Says whether a type is that of the keys of texts. @param {unknown} type */
const isKeyType = (type) =>
  valueTypes(type).some((one) => nameOf(one['typeName']) === 'MessageKey');

/** Says whether a type is a union of kinds, as far as its name or its texts tell. @param {unknown} type */
const isKindType = (type) => {
  const types = valueTypes(type);
  return (
    types.length > 0 &&
    types.every(({ type: one }) =>
      /^TS(?:LiteralType|TypeReference|NullKeyword|UndefinedKeyword|BooleanKeyword|NumberKeyword)$/.test(
        one,
      ),
    )
  );
};

/** Says whether a type is one of a table or a list. @param {unknown} type @returns {boolean} */
const isHolder = (type) =>
  isNode(type) &&
  (type.type === 'TSTypeAnnotation' || type.type === 'TSTypeOperator'
    ? isHolder(type['typeAnnotation'])
    : ['TSArrayType', 'TSMappedType'].includes(type.type) || HOLDERS.has(nameOf(type['typeName'])));

/**
 * Lists the texts of a value, also one that Svelte keeps, and those of a table.
 *
 * @param {unknown} value The value.
 * @param {boolean} inTable Whether to look into an object or a list.
 * @returns {{ node: Node, text: string }[]} The texts.
 */
function valuesOf(value, inTable) {
  if (!isNode(value)) return [];
  if (/^TS(?:As|Satisfies)Expression$/.test(value.type))
    return valuesOf(value['expression'], inTable);
  if (value.type === 'CallExpression') {
    const callee = value['callee'];
    const rune = isNode(callee) && callee.type === 'MemberExpression' ? callee['object'] : callee;
    return ['$state', '$derived'].includes(nameOf(rune))
      ? valuesOf(/** @type {unknown[]} */ (value['arguments'])[0], inTable)
      : [];
  }
  if (inTable && value.type === 'ObjectExpression')
    return /** @type {Node[]} */ (value['properties']).flatMap((one) =>
      valuesOf(one['value'], true),
    );
  if (inTable && value.type === 'ArrayExpression')
    return /** @type {unknown[]} */ (value['elements']).flatMap((one) => valuesOf(one, true));
  return textsOf(value);
}

/** Lists what a function gives back, without the functions inside it. @param {Node} node @returns {unknown[]} */
function givenBack(node) {
  const body = node['body'];
  if (!isNode(body) || body.type !== 'BlockStatement') return [body];
  /** @param {Node} at @returns {unknown[]} */
  const inside = (at) =>
    at.type === 'ReturnStatement'
      ? [at['argument']]
      : /Function/.test(at.type)
        ? []
        : below(at).flatMap(inside);
  return inside(body);
}

/**
 * Lists the values of a file that have a type, each with the names it goes by.
 *
 * @param {Node[]} nodes Every node of the file.
 * @returns {{ type: unknown, name: string, texts: { node: Node, text: string }[] }[]} Them.
 */
function typedValues(nodes) {
  /** @type {{ type: unknown, name: string, texts: { node: Node, text: string }[] }[]} */
  const typed = [];
  /** @type {Map<string, unknown>} */
  const types = new Map();
  for (const node of nodes) {
    if (node.type === 'VariableDeclarator') {
      const [id, init] = [node['id'], node['init']];
      const name = nameOf(id);
      const own = isNode(id) ? id['typeAnnotation'] : undefined;
      const type =
        own ??
        (isNode(init) && init.type === 'TSSatisfiesExpression'
          ? init['typeAnnotation']
          : undefined);
      if (type !== undefined) typed.push({ type, name, texts: valuesOf(init, isHolder(type)) });
      if (own !== undefined) types.set(name, own);
    }
    if (/Function/.test(node.type) && isNode(node['returnType']))
      typed.push({
        type: node['returnType'],
        name: '',
        texts: givenBack(node).flatMap((value) => valuesOf(value, false)),
      });
  }
  for (const node of nodes) {
    const name = node.type === 'AssignmentExpression' ? nameOf(node['left']) : '';
    if (types.has(name))
      typed.push({ type: types.get(name), name, texts: valuesOf(node['right'], false) });
  }
  return typed;
}

/**
 * Finds the names whose values a person may see: they stand in the page, or go to a label, a prop that
 * takes words or a snippet.
 *
 * @param {Node[]} nodes Every node of the file.
 * @returns {Set<string>} The names.
 */
function shownNames(nodes) {
  /** @type {Set<string>} */
  const shown = new Set();
  /** @param {unknown} value @returns {string[]} The names whose values become a part of a value. */
  const partsOf = (value) => {
    if (Array.isArray(value)) return value.flatMap(partsOf);
    if (!isNode(value)) return [];
    if (value.type === 'Identifier') return [nameOf(value)];
    if (value.type === 'ConditionalExpression')
      return partsOf([value['consequent'], value['alternate']]);
    if (value.type === 'BinaryExpression' && value['operator'] !== '+') return [];
    if (value.type === 'MemberExpression') return partsOf(value['object']);
    if (value.type === 'CallExpression' && isNamed(value['callee'], 't')) return [];
    return below(value).flatMap(partsOf);
  };
  /** @param {unknown} value */
  const show = (value) => partsOf(value).forEach((name) => shown.add(name));
  for (const node of nodes) {
    if (node.type === 'Fragment')
      show(/** @type {Node[]} */ (node['nodes']).filter(({ type }) => type === 'ExpressionTag'));
    if (node.type === 'RenderTag') show(node['expression']);
    if (!Array.isArray(node['attributes'])) continue;
    for (const attribute of /** @type {Node[]} */ (node['attributes'])) {
      const name = String(attribute['name']);
      const isWord = /Component$/.test(node.type) ? !isKindProp(node, name) : LABELS.has(name);
      if (attribute.type === 'Attribute' && isWord) show(attribute['value']);
    }
  }
  // What is made of another value shows that one too.
  for (let before = -1; before !== shown.size;) {
    before = shown.size;
    for (const node of nodes) {
      const isEach = node.type === 'EachBlock';
      if (!isEach && node.type !== 'VariableDeclarator') continue;
      const taken = isEach ? node['context'] : node['id'];
      if (isNode(taken) && everything(taken).some((one) => shown.has(nameOf(one))))
        show(isEach ? node['expression'] : node['init']);
    }
  }
  return shown;
}

/** Says whether a prop of a component takes a kind. @param {Node} component @param {string} name */
const isKindProp = (component, name) =>
  KIND_PROPS.has(name) ||
  /^(?:class|data-.*)$/.test(name) ||
  (name === 'name' && NAMED_KIND.has(String(component['name'])));

/** @param {unknown} callee @returns {boolean} */
const isFormatter = (callee) =>
  [callee, isNode(callee) ? callee['property'] : null].some(
    (node) => isNode(node) && FORMATTERS.has(String(node['name'])),
  );

/**
 * Finds the written texts that are known to be no words, by where they stand.
 *
 * @param {Node[]} nodes Every node of the file.
 * @returns {{ known: Set<Node>, kinds: Set<string> }} Their nodes, and the kinds that the file compares.
 */
function knownTexts(nodes) {
  /** @type {Set<Node>} */
  const known = new Set();
  /** @type {Set<string>} */
  const kinds = new Set();
  /** @param {unknown[]} values */
  const know = (...values) => textsOf(values).map(({ node, text }) => (known.add(node), text));
  const shown = shownNames(nodes);
  /** @param {{ node: Node, text: string }[]} texts @param {RegExp} form */
  const knowSome = (texts, form) => {
    for (const { node, text } of texts) if (form.test(text)) known.add(node);
  };
  /** The names that a prop for a kind takes its value from. @type {Set<string>} */
  const givesKind = new Set();
  /** @param {unknown} value */
  const takeKind = (value) => {
    knowSome(textsOf(value), OPTION);
    for (const one of [value].flat()) {
      const inner = isNode(one) && one.type === 'ExpressionTag' ? one['expression'] : one;
      if (!isNode(inner)) continue;
      givesKind.add(nameOf(inner.type === 'MemberExpression' ? inner['object'] : inner));
    }
  };
  for (const { type, name, texts } of typedValues(nodes))
    if (isKindType(type) && !shown.has(name)) knowSome(texts, KIND);
  for (const node of nodes) {
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      const callee = node['callee'];
      const name = nameOf(
        isNode(callee) && callee.type === 'MemberExpression' ? callee['property'] : callee,
      );
      const given = /** @type {unknown[]} */ (node['arguments']);
      // Other things have a set() or an open() too, and may show what they are given.
      if (FIRST_IS_NAME.has(name))
        for (const { node: text, text: first } of textsOf(given[0]))
          if (READS_SELECTOR.has(name) || !WORDS.test(first)) known.add(text);
      // The language of what Intl reads, too.
      const isIntl = isNode(callee) && isNamed(callee['object'], 'Intl');
      if (ALL_ARE_NAMES.has(name) || isIntl)
        for (const { node: text } of given.flatMap((one) => valuesOf(one, true))) known.add(text);
    }
    // Who made the code reads why it stopped.
    if (node.type === 'ThrowStatement' && isNode(node['argument']))
      know(node['argument']['arguments']);
    if (node.type === 'Property' && nameOf(node['key']) === 'headers')
      valuesOf(node['value'], true).forEach(({ node: text }) => known.add(text));
    else if (node.type === 'Property' && KIND_PROPS.has(nameOf(node['key'])))
      takeKind(node['value']);
    if (node.type === 'AssignmentExpression' && isNode(node['left'])) {
      const holder = node['left']['object'];
      if (isNode(holder) && [holder, holder['property']].some((one) => nameOf(one) === 'dataset'))
        know(node['right']);
    }
    if (/^(?:Import|Export).*(?:Declaration|Expression)$/.test(node.type)) know(node['source']);
    if (node.type === 'BinaryExpression' && COMPARISONS.has(String(node['operator'])))
      know(node['left'], node['right']).forEach((text) => kinds.add(text));
    if (node.type === 'SwitchCase') know(node['test']).forEach((text) => kinds.add(text));
    if (node.type === 'MemberExpression') know(node['property']);
    if (node.type === 'Property' || node.type === 'PropertyDefinition') know(node['key']);
    if (node.type === 'StyleDirective') know(node['value']);
    if (node.type === 'SvelteElement') know(node['tag']);
    if (!Array.isArray(node['attributes'])) continue;
    const isOurs = /Component$/.test(node.type);
    for (const attribute of /** @type {Node[]} */ (node['attributes'])) {
      if (attribute.type !== 'Attribute') continue;
      const name = String(attribute['name']);
      if (!isOurs) know(attribute['value']);
      if (name === 'class')
        for (const part of [attribute['value']].flat())
          if (isNode(part)) everything(part).forEach((one) => know(one));
      if (isOurs && isKindProp(node, name)) takeKind(attribute['value']);
    }
  }
  for (const node of nodes) {
    if (node.type !== 'VariableDeclarator' || shown.has(nameOf(node['id']))) continue;
    const init = node['init'];
    const isConst =
      isNode(init) &&
      init.type === 'TSAsExpression' &&
      nameOf(/** @type {Node} */ (init['typeAnnotation'])['typeName']) === 'const';
    if (isConst || givesKind.has(nameOf(node['id']))) knowSome(valuesOf(init, true), KIND);
  }
  return { known, kinds };
}

/**
 * Checks one file.
 *
 * @param {string} path Its path, for the messages.
 * @param {string} source Its text.
 * @param {ReadonlyMap<string, string>} keys The keys that have a text, with the arguments that it takes.
 * @returns {{ problems: string[], used: Set<string> }} Problems by line, and the keys that it uses.
 */
export function sourceProblems(path, source, keys) {
  /** @type {Set<string>} */
  const used = new Set();
  const tree = readTree(path, source);
  if ('problem' in tree) return { problems: [tree.problem], used };

  /** @type {{ line: number, message: string }[]} */
  const found = [];
  /** @param {Node} node @param {string} message */
  const refuse = (node, message) => void found.push({ line: tree.lineOf(node.start), message });
  const nodes = everything(tree.root);
  const isStrict = path.endsWith('.svelte') || path.startsWith(`${APP}/src/routes/`);
  const { known, kinds } = knownTexts(nodes);
  for (const text of typeTexts(tree.root)) kinds.add(text);

  // The reasons, and what each of them is for.
  const reasons = source.split('\n').flatMap((line, index) => {
    const [, what, why = ''] = REASON.exec(line.trimEnd()) ?? [];
    if (what === undefined) return [];
    const units = nodes.filter(
      ({ type, start }) => UNITS.test(type) && tree.lineOf(start) === index + 2,
    );
    return [{ line: index + 1, what, why, units: new Set(units.flatMap(near)), needed: false }];
  });
  /** @param {Node} node @param {string} what */
  const isExcused = (node, what) => {
    const reason = reasons.find((one) => one.what === what && one.units.has(node));
    if (reason === undefined || reason.why.trim() === '') return false;
    return (reason.needed = true);
  };
  /** @param {unknown} value @param {string} where */
  const refuseWords = (value, where) => {
    for (const { node, text: words } of textsOf(value)) {
      known.add(node);
      if (LETTER.test(words) && words.trim() !== NAME)
        refuse(node, `"${words.trim()}" is written out${where}; use t() or Msg with a key`);
    }
  };
  const declared = nodes.filter(({ type }) => type === 'VariableDeclaration');
  /** Gives what a constant of this file holds, and any other value as it is. @param {unknown} value */
  const constantOf = (value) => {
    const [part, ...more] = Array.isArray(value) ? value : [value];
    const inner = isNode(part) && part.type === 'ExpressionTag' ? part['expression'] : part;
    if (more.length > 0 || !isNode(inner) || inner.type !== 'Identifier') return value;
    const found = declared.flatMap((one) =>
      /** @type {Node[]} */ (one['declarations'])
        .filter(({ id }) => isNamed(id, nameOf(inner)))
        .map(({ init }) => (one['kind'] === 'const' ? init : null)),
    );
    // Two of the same name, or one that may change, are not told apart here.
    const [only] = found;
    return found.length === 1 && isNode(only) && namesIn(only) !== null
      ? only
      : found.length === 1 && writtenOut(only) !== null
        ? only
        : value;
  };
  /**
   * Holds a use of a text to its key and its arguments.
   *
   * @param {Node} node The call or the component.
   * @param {unknown} givenKey What it gives as the key.
   * @param {unknown} givenArgs What it gives as the arguments.
   */
  const needText = (node, givenKey, givenArgs) => {
    const [key, args] = [constantOf(givenKey), constantOf(givenArgs)];
    for (const { node: text } of textsOf(key)) known.add(text);
    const names = writtenOut(key);
    const given = namesIn(args);
    for (const name of names ?? textsOf(key).map(({ text }) => text)) {
      const wanted = keys.get(name);
      if (wanted === undefined) refuse(node, `there is no text with the key ${name}`);
      else used.add(name);
      if (names !== null && wanted !== undefined && given !== null && wanted !== given)
        refuse(node, `${name} takes the arguments (${wanted}), not (${given})`);
    }
    if ((names === null || given === null) && !isExcused(node, 'key'))
      refuse(
        node,
        `the ${names === null ? 'key is' : 'arguments are'} not written out here, so nobody checks them; write them out, or put "i18n-lint key: <reason>" on the line above`,
      );
  };

  // A table that says so by its type is one of keys; typecheck holds it to the keys that there are.
  for (const node of nodes) {
    const typed = typedValues([node]).filter(({ type }) => isKeyType(type));
    for (const { node: text, text: key } of typed.flatMap(({ texts }) => texts)) {
      const wanted = keys.get(key);
      known.add(text);
      if (wanted === undefined) refuse(text, `there is no text with the key ${key}`);
      else used.add(key);
      if (wanted && !isExcused(text, 'key') && !isExcused(node, 'key'))
        refuse(
          text,
          `${key} takes the arguments (${wanted}), and nobody compares them with what a table is used for; put "i18n-lint key: <reason>" on the line above it`,
        );
    }
  }

  const translates = !TRANSLATORS.has(path);
  /** What the file takes from the translation; each may only be called, under its own name. */
  const taken = new Set();
  /** The places where it may stand, and those where Intl may. */
  const placed = new Set();
  for (const node of nodes) {
    if (node.type === 'Fragment') refuseWords(node['nodes'], '');
    if (Array.isArray(node['attributes'])) {
      const attributes = /** @type {Node[]} */ (node['attributes']);
      /** @param {string} name */
      const valueOf = (name) => attributes.find((one) => one['name'] === name)?.['value'];
      const isButton =
        node['name'] === 'input' &&
        valueOf('type') !== undefined &&
        (writtenOut(valueOf('type')) ?? ['submit']).some((type) =>
          ['submit', 'button', 'reset'].includes(type),
        );
      for (const attribute of attributes) {
        const name = String(attribute['name']);
        if (
          attribute.type === 'Attribute' &&
          (LABELS.has(name.toLowerCase()) ||
            (name === 'value' && isButton) ||
            (name === 'content' && node['name'] === 'meta'))
        )
          refuseWords(attribute['value'], ` in ${name}`);
      }
      if (node.type === 'Component' && node['name'] === 'Msg') {
        if (attributes.some(({ type }) => type !== 'Attribute')) needText(node, null, null);
        else needText(node, valueOf('key'), valueOf('args'));
      }
    }
    if (
      (node.type === 'StyleDirective' && node['name'] === 'content') ||
      (node.type === 'Declaration' && node['property'] === 'content')
    )
      if (hasWords(String(node['value'])) || node.type === 'StyleDirective')
        refuse(node, 'a style writes words with content; put them in the page');

    if (node.type === 'ImportDeclaration') {
      const from = String(/** @type {Node} */ (node['source'])['value']);
      const isMsg = from.endsWith('/Msg.svelte');
      if (translates && (isMsg || from.endsWith('/i18n/index.svelte.ts')))
        for (const one of /** @type {Node[]} */ (node['specifiers'])) {
          const local = String(/** @type {Node} */ (one['local'])['name']);
          const imported = isNode(one['imported']) ? String(one['imported']['name']) : null;
          const name = isMsg ? 'Msg' : (imported ?? '*');
          if (name === '*' || name === 'parts' || (['t', 'Msg'].includes(name) && local !== name))
            refuse(one, 'take t or Msg from the translation, under its own name');
          else if (local === 't' || local === 'Msg') taken.add(local);
          everything(one).forEach((part) => placed.add(part));
        }
    }
    if (node.type === 'CallExpression') {
      const callee = node['callee'];
      const given = /** @type {unknown[]} */ (node['arguments']);
      if (isNamed(callee, 't') || (translates && isNamed(callee, 'textFor'))) {
        placed.add(callee);
        if (translates) needText(node, given[0], isNamed(callee, 't') ? given[1] : undefined);
      }
      if (isFormatter(callee))
        for (const argument of given) {
          // The code of a currency, a region or a day.
          for (const { node: text } of textsOf(argument)) known.add(text);
          for (const part of isNode(argument) ? everything(argument) : [])
            if (isProperty(part, 'i18n', 'locale'))
              refuse(part, 'numbers and dates go by i18n.region; i18n.locale is for the words');
        }
    }
    // What stops the code is for the person who writes it; in a component it may end up on the screen.
    if (
      !isStrict &&
      ((node.type === 'NewExpression' && /Error$/.test(nameOf(node['callee']))) ||
        (node.type === 'CallExpression' && isNamed(node['callee'], 'mistake')))
    )
      for (const { node: text } of textsOf(node['arguments'])) known.add(text);

    if (node.type === 'MemberExpression') {
      const object = node['object'];
      const intl =
        isNode(object) && object.type === 'MemberExpression' ? object['property'] : object;
      if (INTL.has(nameOf(node['property']))) placed.add(intl);
      if (node['computed'] !== true && nameOf(node['property']) !== 'Intl')
        placed.add(node['property']);
    }
    if (node.type === 'Property' && node['computed'] !== true && node['shorthand'] !== true)
      placed.add(node['key']);
    if (path !== NUMBERS && WRITERS.test(nameOf(node)))
      refuse(node, `${nameOf(node)} does not write as the app does; use intl.ts`);
  }
  for (const node of nodes) {
    if (
      path !== NUMBERS &&
      nameOf(node) === 'Intl' &&
      (node.type === 'Literal' || !placed.has(node))
    )
      refuse(node, 'Intl belongs in intl.ts, which knows the decimals of each currency');
    if (node.type === 'Identifier' && taken.has(node['name']) && !placed.has(node))
      refuse(node, `${node['name']} may only be used in place, so that its key can be checked`);
  }

  // Keys that a table names count only where a reason says that the table is used, or in a keeper.
  const isKeeper =
    KEEPERS.has(path) || reasons.some(({ what, needed }) => what === 'key' && needed);
  for (const node of nodes) {
    if (known.has(node) && !isKeeper) continue;
    if (!['Literal', 'TemplateElement', 'Text'].includes(node.type)) continue;
    for (const { text } of textsOf(node)) {
      if (isKeeper && keys.has(text)) used.add(text);
      else if (known.has(node) || BUILDERS.has(path) || !LETTER.test(text) || text.trim() === NAME)
        continue;
      else if (
        isStrict
          ? ROUTE.test(text) || START.test(text) || (KIND.test(text) && kinds.has(text))
          : !WORDS.test(text)
      )
        continue;
      else if (!isExcused(node, 'words'))
        refuse(
          node,
          `"${text.trim()}" is written out; use t() or Msg with a key, or, when nobody reads it, put "i18n-lint words: <reason>" on the line above`,
        );
    }
  }
  for (const { line, what, why, needed } of reasons)
    if (!needed)
      found.push({
        line,
        message:
          why.trim() === ''
            ? `i18n-lint ${what}: says no reason`
            : `nothing on the next line needs this reason for ${what}`,
      });
  const problems = found
    .sort((one, other) => one.line - other.line)
    .map(({ line, message }) => `${path}:${line}: ${message}`);
  return { problems: [...new Set(problems)], used };
}

/** Says whether the value of content in a style shows words. @param {string} value */
const hasWords = (value) => /["'][^"']*\p{L}|attr\(/u.test(value);

/**
 * Checks the texts and the sources of the app.
 *
 * @param {string} app The folder of the app.
 * @returns {{ problems: string[], keys: number, languages: number }} Problems, and how much there is.
 */
export function i18nProblems(app) {
  const {
    catalogs,
    problems: wrong,
    languages,
  } = buildCatalogs(readMessages(join(app, MESSAGES)), false);
  const problems = wrong.map((problem) => `${APP}/${MESSAGES}/${problem}`);
  const keys = new Map(
    Object.entries(catalogs['en'] ?? {}).map(([key, message]) => [key, argumentsOf(message)]),
  );
  /** @type {Set<string>} */
  const unused = new Set(keys.keys());
  const files = readdirSync(join(app, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(?:svelte|ts)$/.test(name))
    .sort();
  for (const name of files) {
    const source = readFileSync(join(app, 'src', name), 'utf8');
    const checked = sourceProblems(`${APP}/src/${name.replaceAll('\\', '/')}`, source, keys);
    problems.push(...checked.problems);
    for (const key of checked.used) unused.delete(key);
  }
  for (const name of readdirSync(join(app, 'src'), { recursive: true, encoding: 'utf8' }))
    if (name.endsWith('.css'))
      for (const [, value = ''] of readFileSync(join(app, 'src', name), 'utf8').matchAll(
        /[\s;{]content\s*:([^;}]*)/g,
      ))
        if (hasWords(value))
          problems.push(`${APP}/src/${name.replaceAll('\\', '/')}: writes words with content`);
  for (const key of unused) problems.push(`${APP}/${MESSAGES}/en.json: nothing uses ${key}`);
  return { problems, keys: keys.size, languages };
}

if (isMain(import.meta.url)) {
  const { problems, keys, languages } = i18nProblems(join(ownRoot(), APP));
  /** @param {number} count @param {string} one */
  const several = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;
  report('i18n', problems, ` (${several(keys, 'key')}, ${several(languages, 'language')})`);
}
