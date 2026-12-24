// The language lint: every word that a person sees goes through the translation. It refuses, in the app's
// sources, a word that is written out, a key that no text has, a text that nothing uses, a number that
// is not written by intl.ts, and one that goes by the language of the words. The texts themselves are held to the rules of catalog-plugin.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'svelte/compiler';
import { buildCatalogs, readMessages } from '../apps/web/src/lib/i18n/catalog-plugin.ts';
import { isMain, report } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';

/** @typedef {{ type: string, start: number, end: number, [key: string]: unknown }} Node */

/** The app, and the one file in it that writes numbers. */
const APP = 'apps/web';
const NUMBERS = `${APP}/src/lib/i18n/intl.ts`;
const MESSAGES = 'src/lib/i18n/messages';
/** What intl.ts writes, which goes by the region of the phone. */
const FORMATTERS = new Set(['formatMoney', 'formatDay', 'formatWhen', 'formatCount']);
/** Attributes whose text a person sees or hears. */
const LABELS = new Set(['aria-label', 'title', 'placeholder', 'alt']);
/** The one word that is the same in every language. */
const NAME = 'Pitchkin';
const LETTER = /\p{L}/u;

/** @param {unknown} value @returns {value is Node} */
const isNode = (value) =>
  typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string';

/**
 * Lists a node and everything below it, in no order.
 *
 * @param {unknown} root The node.
 * @returns {Node[]} Them.
 */
function everything(root) {
  /** @type {Node[]} */
  const all = [];
  const open = [root].filter(isNode);
  for (let node = open.pop(); node !== undefined; node = open.pop()) {
    all.push(node);
    open.push(...Object.values(node).flat().filter(isNode));
  }
  return all;
}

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

/** @param {unknown} callee @returns {boolean} */
const isFormatter = (callee) =>
  [callee, isNode(callee) ? callee['property'] : null].some(
    (node) => isNode(node) && FORMATTERS.has(String(node['name'])),
  );

/**
 * Checks one file.
 *
 * @param {string} path Its path, for the messages.
 * @param {string} source Its text.
 * @param {ReadonlySet<string>} keys The keys that have a text.
 * @returns {{ problems: string[], used: Set<string> }} Problems by line, and the keys that it holds.
 */
export function sourceProblems(path, source, keys) {
  // Svelte reads the TypeScript of a component, so a file of TypeScript is read as one.
  const text = path.endsWith('.svelte')
    ? source
    : `<script lang="ts">${source.replaceAll('</script', '<\\/script')}</script>`;
  /** @type {Set<string>} */
  const used = new Set();
  /** @type {Node} */
  let root;
  try {
    root = /** @type {Node} */ (/** @type {unknown} */ (parse(text, { modern: true })));
  } catch (error) {
    const at = /** @type {{ start?: { line?: number }, message?: string }} */ (error);
    const [why] = String(at.message).split('\n');
    return { problems: [`${path}:${at.start?.line ?? 1}: cannot be read: ${why}`], used };
  }

  /** @type {{ at: number, message: string }[]} */
  const found = [];
  /** @param {Node} node @param {string} message */
  const refuse = (node, message) => void found.push({ at: node.start, message });
  /** @param {unknown} value @param {string} where */
  const refuseWords = (value, where) => {
    for (const { node, text: words } of textsOf(value))
      if (LETTER.test(words) && words.trim() !== NAME)
        refuse(node, `"${words.trim()}" is written out${where}; use t() or Msg with a key`);
  };
  /** @param {unknown} value */
  const needKeys = (value) => {
    for (const { node, text: key } of textsOf(value))
      if (!keys.has(key)) refuse(node, `there is no text with the key ${key}`);
  };

  for (const node of everything(root)) {
    // A text that is the whole key counts as a use, whatever it stands in; the words of a page do not.
    const isText = ['Attribute', 'Literal', 'TemplateLiteral'].includes(node.type);
    const texts = isText ? textsOf(node.type === 'Attribute' ? node['value'] : node) : [];
    if (texts.length === 1 && keys.has(texts[0].text)) used.add(texts[0].text);

    if (node.type === 'Fragment') refuseWords(node['nodes'], '');
    if (node.type === 'Attribute' && LABELS.has(String(node['name'])))
      refuseWords(node['value'], ` in ${node['name']}`);
    if (node.type === 'CallExpression' && isNamed(node['callee'], 't'))
      needKeys(/** @type {unknown[]} */ (node['arguments'])[0]);
    if (node.type === 'CallExpression' && isFormatter(node['callee']))
      for (const argument of /** @type {unknown[]} */ (node['arguments']))
        for (const part of everything(argument))
          if (isProperty(part, 'i18n', 'locale'))
            refuse(part, 'numbers and dates go by i18n.region; i18n.locale is for the words');
    if (node.type === 'Component' && node['name'] === 'Msg')
      for (const attribute of /** @type {Node[]} */ (node['attributes']))
        if (attribute['name'] === 'key') needKeys(attribute['value']);
    if (path !== NUMBERS && (isNamed(node, 'NumberFormat') || node['value'] === 'NumberFormat'))
      refuse(
        node,
        'Intl.NumberFormat belongs in intl.ts, which knows the decimals of each currency',
      );
  }
  const problems = found
    .sort((one, other) => one.at - other.at)
    .map(({ at, message }) => `${path}:${text.slice(0, at).split('\n').length}: ${message}`);
  return { problems: [...new Set(problems)], used };
}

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
  const keys = new Set(Object.keys(catalogs['en'] ?? {}));
  /** @type {Set<string>} */
  const unused = new Set(keys);
  const files = readdirSync(join(app, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(?:svelte|ts)$/.test(name))
    .sort();
  for (const name of files) {
    const source = readFileSync(join(app, 'src', name), 'utf8');
    const checked = sourceProblems(`${APP}/src/${name.replaceAll('\\', '/')}`, source, keys);
    problems.push(...checked.problems);
    for (const key of checked.used) unused.delete(key);
  }
  for (const key of unused) problems.push(`${APP}/${MESSAGES}/en.json: nothing uses ${key}`);
  return { problems, keys: keys.size, languages };
}

if (isMain(import.meta.url)) {
  const { problems, keys, languages } = i18nProblems(join(ownRoot(), APP));
  /** @param {number} count @param {string} one */
  const several = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;
  report('i18n', problems, ` (${several(keys, 'key')}, ${several(languages, 'language')})`);
}
