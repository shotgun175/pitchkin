// The interface lint: what a person typed is only ever shown as text. It refuses, in the app's sources,
// every way to turn a text into HTML, script, an address, a class or a style. It reads the syntax tree
// that Svelte itself makes, so a comment or a text that only names such a thing passes.
//
// An address, a class or a style that is put together needs a reason on the line above its element:
//   <!-- ui-lint: a path made of a group id -->
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'svelte/compiler';
import { isMain, report } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';

/**
 * A node of the tree. Svelte's nodes, those of JavaScript and those of TypeScript differ in what else
 * they have, so that is read with care.
 *
 * @typedef {{ type: string, start: number, end: number, [key: string]: unknown }} Node
 */
/** @typedef {(node: Node, message: string) => void} Refuse */

/** What turns a text into HTML, as a property, as the text of its name, or as an attribute. */
const HTML_NAMES = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'srcdoc']);
const TIMERS = new Set(['setTimeout', 'setInterval']);
const BINDINGS = new Set(['innerText', 'textContent', 'innerHTML']);
/** Attributes whose value a person's text must never be part of. */
const FIXED = new Set(['href', 'src', 'srcset', 'class']);
/** Components take what they are given and hold their own elements to these rules. */
const COMPONENTS = new Set(['Component', 'SvelteComponent', 'SvelteSelf']);
const PAGE_MODULES = new Set(['$app/state', '$app/stores']);
const WHY =
  'write it out, or say on the line above the element why no text of a person gets in: <!-- ui-lint: reason -->';
const REASON = /^\s*ui-lint:\s*\S/;

/**
 * Says whether a value is a node of the tree.
 *
 * @param {unknown} value Any value.
 * @returns {value is Node} True for a node.
 */
const isNode = (value) =>
  typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string';

/**
 * Lists the nodes right below a node.
 *
 * @param {Node} node The node.
 * @returns {Node[]} Them.
 */
const below = (node) => Object.values(node).flat().filter(isNode);

/**
 * Lists a node and everything below it.
 *
 * @param {Node} root The node.
 * @returns {Node[]} Them, a node before what is below it.
 */
function everything(root) {
  /** @type {Node[]} */
  const all = [];
  const open = [root];
  for (let node = open.pop(); node !== undefined; node = open.pop()) {
    all.push(node);
    open.push(...below(node).reverse());
  }
  return all;
}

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
  return property.type === 'Literal' ? String(property['value']) : '';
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
 * Gives the name that a chain of properties starts from: a for a.b.c.
 *
 * @param {unknown} node The end of the chain.
 * @returns {string} The name, or nothing when it starts with something else.
 */
function startOf(node) {
  let at = bare(node);
  while (isNode(at) && at.type === 'MemberExpression') at = bare(at['object']);
  return isNode(at) && at.type === 'Identifier' ? String(at['name']) : '';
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
 * Finds the names under which a file knows SvelteKit's page, or a part of it.
 *
 * @param {Node[]} nodes The nodes of the file.
 * @returns {Set<string>} The names.
 */
function pageNames(nodes) {
  /** @type {Set<string>} */
  const names = new Set();
  for (const node of nodes) {
    if (node.type !== 'ImportDeclaration') continue;
    const source = node['source'];
    if (!isNode(source) || !PAGE_MODULES.has(String(source['value']))) continue;
    for (const specifier of below(node))
      if (specifier.type === 'ImportSpecifier' && nameOf(specifier['imported']) === 'page') {
        const local = nameOf(specifier['local']);
        names.add(local).add(`$${local}`);
      }
  }
  // A name may stand for another one, so this goes on until none is new.
  for (let size = -1; size !== names.size;) {
    size = names.size;
    for (const node of nodes)
      if (node.type === 'VariableDeclarator' && names.has(startOf(node['init']))) {
        const name = nameOf(node['id']);
        if (name !== '') names.add(name);
      }
  }
  return names;
}

/**
 * Checks the code of a file, that in its markup included.
 *
 * @param {Node[]} nodes The nodes of the file.
 * @param {Refuse} refuse Takes a problem.
 */
function checkCode(nodes, refuse) {
  const pages = pageNames(nodes);
  for (const node of nodes) {
    const name = nameOf(node);
    switch (node.type) {
      case 'Identifier':
        if (name === 'eval') refuse(node, 'eval turns a text into code');
        break;
      case 'MemberExpression':
        if (HTML_NAMES.has(name)) refuse(node, `${name} turns a text into HTML`);
        if (/^write(?:ln)?$/.test(name) && /document$/i.test(nameOf(bare(node['object']))))
          refuse(node, 'document.write turns a text into HTML');
        if (name === 'hash' && pages.has(startOf(node['object'])))
          refuse(node, 'the .hash of the page may hold the secret of a link');
        break;
      case 'Property': {
        const key = isNode(node['key']) ? node['key'] : undefined;
        if (key?.type === 'Identifier' && node['computed'] !== true && HTML_NAMES.has(nameOf(key)))
          refuse(key, `${nameOf(key)} turns a text into HTML`);
        break;
      }
      case 'Literal':
        if (typeof node['value'] === 'string' && HTML_NAMES.has(node['value']))
          refuse(node, `${node['value']} turns a text into HTML`);
        break;
      case 'NewExpression':
      case 'CallExpression': {
        const callee = nameOf(bare(node['callee']));
        const [first] = /** @type {unknown[]} */ (node['arguments']);
        if (callee === 'Function') refuse(node, 'Function turns a text into code');
        if (TIMERS.has(callee) && isText(first))
          refuse(node, `${callee} with a text runs it as code`);
        break;
      }
      case 'VariableDeclarator':
        if (pages.has(startOf(node['init'])) && isNode(node['id']) && takesHash(node['id']))
          refuse(node, 'the .hash of the page may hold the secret of a link');
        break;
    }
  }
}

/**
 * Says whether a pattern such as { url: { hash } } takes a hash out of an object.
 *
 * @param {Node} pattern The pattern.
 * @returns {boolean} True when it does.
 */
function takesHash(pattern) {
  if (pattern.type !== 'ObjectPattern') return false;
  return everything(pattern).some((node) => {
    const key = node['key'];
    if (node.type !== 'Property' || !isNode(key)) return false;
    return nameOf(key) === 'hash' || key['value'] === 'hash';
  });
}

/**
 * Checks one element and its attributes.
 *
 * @param {Node} element The element, or a component.
 * @param {boolean} isExcepted Whether there is a reason on the line above.
 * @param {Refuse} refuse Takes a problem.
 */
function checkElement(element, isExcepted, refuse) {
  const isComponent = COMPONENTS.has(element.type);
  const tag = element['tag'];
  if (element.type === 'SvelteElement' && isNode(tag) && tag.type !== 'Literal')
    refuse(element, '<svelte:element> takes a tag that is written here');
  for (const attribute of /** @type {Node[]} */ (element['attributes'])) {
    const name = String(attribute['name'] ?? '');
    const value = attribute['value'];
    // A short form, such as style:width, stands for a value of that name.
    const hasValue =
      (attribute.type === 'StyleDirective' && value === true) ||
      [value].flat().some((part) => isNode(part) && part.type === 'ExpressionTag');
    const isFixed = Array.isArray(value) && !hasValue;
    if (attribute.type === 'SpreadAttribute' && !isComponent)
      refuse(attribute, 'a spread on an element may set any attribute; name each one');
    if (attribute.type === 'BindDirective' && BINDINGS.has(name))
      refuse(attribute, `bind:${name} writes a text into the page`);
    if (attribute.type === 'StyleDirective' && hasValue && !isExcepted)
      refuse(attribute, `style:${name} has a value; ${WHY}`);
    if (attribute.type !== 'Attribute') continue;
    if (name.toLowerCase() === 'style')
      refuse(
        attribute,
        'a style= attribute is refused by the content policy; use a class or style:',
      );
    else if (HTML_NAMES.has(name)) refuse(attribute, `${name} turns a text into HTML`);
    else if (/^on/i.test(name) && isFixed && !isComponent)
      refuse(attribute, `${name} with a text is code that the content policy refuses`);
    else if (FIXED.has(name.toLowerCase()) && hasValue && !isExcepted)
      refuse(attribute, `${name} has a value; ${WHY}`);
  }
}

/**
 * Checks one file.
 *
 * @param {string} path Its path, for the messages.
 * @param {string} source Its text.
 * @returns {string[]} Problems, by line.
 */
export function uiProblems(path, source) {
  // Svelte reads the TypeScript of a component, so a file of TypeScript is read as one. The first line
  // stays the first, and "<\/" means the same as "</" wherever code may hold it.
  const text = path.endsWith('.svelte')
    ? source
    : `<script lang="ts">${source.replaceAll('</script', '<\\/script')}</script>`;
  /** @type {Node[]} */
  let nodes;
  try {
    nodes = everything(
      /** @type {Node} */ (/** @type {unknown} */ (parse(text, { modern: true }))),
    );
  } catch (error) {
    const at = /** @type {{ start?: { line?: number }, message?: string }} */ (error);
    const [why] = String(at.message).split('\n');
    return [`${path}:${at.start?.line ?? 1}: cannot be read: ${why}`];
  }
  /** @param {number} offset @returns {number} */
  const lineOf = (offset) => text.slice(0, offset).split('\n').length;
  /** @type {Set<string>} */
  const problems = new Set();
  /** @type {Refuse} */
  const refuse = (node, message) => void problems.add(`${path}:${lineOf(node.start)}: ${message}`);

  const reasons = nodes.filter(
    (node) => node.type === 'Comment' && REASON.test(String(node['data'])),
  );
  const excepted = new Set(reasons.map((comment) => lineOf(comment.end) + 1));
  for (const node of nodes) {
    if (node.type === 'HtmlTag') refuse(node, '{@html} turns a text into HTML');
    // The attributes of a script or style tag are Svelte's own.
    if (Array.isArray(node['attributes']) && 'fragment' in node)
      checkElement(node, excepted.has(lineOf(node.start)), refuse);
  }
  checkCode(nodes, refuse);
  return [...problems];
}

/**
 * Checks the sources of the app.
 *
 * @param {string} root The repository root.
 * @returns {string[]} Problems.
 */
function appProblems(root) {
  const folder = join(root, 'apps', 'web', 'src');
  const files = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(?:svelte|ts)$/.test(name))
    .sort();
  if (files.length === 0) return ['apps/web/src: holds no sources, so nothing was checked'];
  return files.flatMap((name) =>
    uiProblems(
      `apps/web/src/${name.replaceAll('\\', '/')}`,
      readFileSync(join(folder, name), 'utf8'),
    ),
  );
}

if (isMain(import.meta.url)) report('ui-lint', appProblems(ownRoot()));
