// An ESLint rule: every SQL statement is one whole literal. Nothing is added to it or put into it, so
// no value can become SQL: a value is bound, and an IN list binds one JSON array and reads it with
// json_each (spec 12.2, T4). A text that only continues a statement which starts elsewhere is refused
// when a list is joined into it, in place or through a variable; no-restricted-syntax cannot say
// this, because a selector does not follow a variable to its value.

/** @typedef {import('eslint').Rule.Node} Node */

/** The start of a statement in upper case, as all SQL here is written. */
const STATEMENT = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|WITH)\b/;
/**
 * The start of a statement in lower case. One word is not enough, because "select" and "with" start
 * ordinary phrases too, so a second word of SQL must follow.
 */
const LOWER_STATEMENT =
  /^\s*(?:select\b[^]*\bfrom\b|(?:insert(?:\s+or\s+\w+)?|replace)\s+into\b|update\s+(?:or\s+\w+\s+)?\S+\s+(?:as\s+\S+\s+)?set\b|delete\s+from\b)/;
/** What stands for a value when a text is read whole. */
const VALUE = '?';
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
  if (node.type === 'TemplateLiteral')
    return node.quasis.map(({ value }) => value.cooked ?? value.raw);
  if (node.type === 'Literal') return typeof node.value === 'string' ? [node.value] : [];
  if (!isConcatenation(node)) return [];
  const { left, right } = /** @type {import('estree').BinaryExpression} */ (node);
  return [...textsOf(/** @type {Node} */ (left)), ...textsOf(/** @type {Node} */ (right))];
}

/**
 * Returns the whole text a template or a concatenation builds, with VALUE in place of each value.
 *
 * @param {Node} node A node.
 * @returns {string} The text.
 */
function wholeText(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral') {
    return textsOf(node)
      .map((text, index) => {
        const value = node.expressions[index];
        return value === undefined ? text : text + wholeText(/** @type {Node} */ (value));
      })
      .join('');
  }
  if (!isConcatenation(node)) return VALUE;
  const { left, right } = /** @type {import('estree').BinaryExpression} */ (node);
  return wholeText(/** @type {Node} */ (left)) + wholeText(/** @type {Node} */ (right));
}

/** @type {import('eslint').Rule.RuleModule} */
export const noJoinedSql = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep every SQL statement one whole literal.' },
    messages: {
      joined:
        'Write each SQL statement as one whole literal and bind its values; a list binds as one JSON array read with json_each.',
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
      if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return;
      const texts = textsOf(node);
      const whole = wholeText(node);
      const isStatement =
        LOWER_STATEMENT.test(whole) || [whole, ...texts].some((text) => STATEMENT.test(text));
      const takesList = texts.some((text) => LIST_FOLLOWS.test(text));
      if (isStatement || (takesList && holdsJoin(node, new Set())))
        context.report({ node, messageId: 'joined' });
    };
    return { TemplateLiteral: check, BinaryExpression: check };
  },
};
