// The syntax tree of the app's sources, for the lints that read it. Svelte itself makes it, so a comment or a
// text that only names a thing is told from its use.
import { parse } from 'svelte/compiler';

/**
 * A node of the tree. Svelte's nodes, those of JavaScript and those of TypeScript differ in what else
 * they have, so that is read with care.
 *
 * @typedef {{ type: string, start: number, end: number, [key: string]: unknown }} Node
 */
/** Types are not there when the app runs. */
const TYPES =
  /^TS(?:TypeAnnotation|TypeParameter\w*|InterfaceDeclaration|TypeAliasDeclaration|DeclareFunction|TypeReference|UnionType|IntersectionType|LiteralType|ArrayType|TupleType|TypeLiteral|TypeOperator|TypeQuery|FunctionType|IndexedAccessType|ConditionalType|MappedType|ImportType|\w+Keyword)$/;

/**
 * Says whether a value is a node of the tree.
 *
 * @param {unknown} value Any value.
 * @returns {value is Node} True for a node.
 */
export const isNode = (value) =>
  typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string';

/**
 * Lists the nodes right below a node, without types.
 *
 * @param {Node} node The node.
 * @returns {Node[]} Them.
 */
export const below = (node) =>
  Object.values(node)
    .flat()
    .filter(isNode)
    .filter((child) => !TYPES.test(child.type));

/**
 * Lists a node and everything below it.
 *
 * @param {Node} root The node.
 * @returns {Node[]} Them, a node before what is below it.
 */
export function everything(root) {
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
 * Reads a source of the app.
 *
 * @param {string} path Its path, for the message.
 * @param {string} source Its text.
 * @returns {{ root: Node, lineOf: (offset: number) => number } | { problem: string }} The tree with the line
 *   of each place in it, or why it cannot be read.
 */
export function readTree(path, source) {
  // Svelte reads the TypeScript of a component, so a file of TypeScript is read as one. The first line
  // stays the first, and "<\/" means the same as "</" wherever code may hold it.
  const text = path.endsWith('.svelte')
    ? source
    : `<script lang="ts">${source.replaceAll('</script', '<\\/script')}</script>`;
  try {
    return {
      root: /** @type {Node} */ (/** @type {unknown} */ (parse(text, { modern: true }))),
      lineOf: (offset) => text.slice(0, offset).split('\n').length,
    };
  } catch (error) {
    const at = /** @type {{ start?: { line?: number }, message?: string }} */ (error);
    const [why] = String(at.message).split('\n');
    return { problem: `${path}:${at.start?.line ?? 1}: cannot be read: ${why}` };
  }
}
