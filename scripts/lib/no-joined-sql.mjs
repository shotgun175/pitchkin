// An ESLint rule: SQL never holds a joined list, written in place or through a variable. An IN list
// binds one JSON array and reads it with json_each (spec 12.2, T4). no-restricted-syntax cannot say
// this, because a selector does not follow a variable to its value.

/** @typedef {import('eslint').Rule.Node} Node */

// Upper case only, as all SQL here is written: "Select one of" and "with" start ordinary sentences.
const STATEMENT = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH)\b/;
/** The end of a text after which a list follows, for SQL that starts in another variable. */
const LIST_FOLLOWS = /\bIN\s*\($/;

/**
 * Says whether a node adds texts together.
 *
 * @param {Node} node A node.
 * @returns {boolean} True for a "+".
 */
function isConcatenation(node) {
  return node.type === 'BinaryExpression' && node.operator === '+';
}

/**
 * Returns the fixed texts of a template or of a concatenation.
 *
 * @param {Node} node A node.
 * @returns {string[]} The texts, in order.
 */
function textsOf(node) {
  if (node.type === 'TemplateLiteral') return node.quasis.map((quasi) => quasi.value.raw);
  if (node.type === 'Literal') return typeof node.value === 'string' ? [node.value] : [];
  if (node.type !== 'BinaryExpression' || node.operator !== '+') return [];
  return [
    ...textsOf(/** @type {Node} */ (node.left)),
    ...textsOf(/** @type {Node} */ (node.right)),
  ];
}

/** @type {import('eslint').Rule.RuleModule} */
export const noJoinedSql = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep joined lists out of SQL.' },
    messages: {
      joined: 'Do not build SQL by joining arrays; bind one JSON array and read it with json_each.',
    },
    schema: [],
  },
  create(context) {
    const { sourceCode } = context;

    /**
     * Says whether a value comes from a .join() call, following variables to what they are given.
     *
     * @param {Node} node An expression.
     * @param {Set<unknown>} seen Variables already followed.
     * @returns {boolean} True when it does.
     */
    const holdsJoin = (node, seen) => {
      if (
        node.type === 'CallExpression' &&
        node.callee.type === 'MemberExpression' &&
        node.callee.property.type === 'Identifier' &&
        node.callee.property.name === 'join'
      )
        return true;
      if (node.type === 'Identifier') {
        const variable = sourceCode
          .getScope(node)
          .references.find((reference) => reference.identifier === node)?.resolved;
        if (!variable || seen.has(variable)) return false;
        seen.add(variable);
        return variable.references.some(
          ({ writeExpr }) => writeExpr && holdsJoin(/** @type {Node} */ (writeExpr), seen),
        );
      }
      return (sourceCode.visitorKeys[node.type] ?? [])
        .flatMap((key) => /** @type {Record<string, any>} */ (node)[key] ?? [])
        .some((child) => child !== null && holdsJoin(child, seen));
    };

    /** @param {Node} node @returns {void} */
    const check = (node) => {
      // The outermost concatenation speaks for its parts.
      if (node.parent && isConcatenation(node.parent)) return;
      const texts = textsOf(node);
      const isSql = texts.some((text) => STATEMENT.test(text) || LIST_FOLLOWS.test(text));
      if (isSql && holdsJoin(node, new Set())) context.report({ node, messageId: 'joined' });
    };
    return { TemplateLiteral: check, BinaryExpression: check };
  },
};
