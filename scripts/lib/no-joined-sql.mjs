// An ESLint rule: every SQL statement is one whole literal. Nothing is added to it or put into it, so
// no value can become SQL: a value is bound, and an IN list binds one JSON array and reads it with
// json_each (spec 12.2, T4). A text that only continues a statement which starts elsewhere is refused
// when a list is joined into it, in place or through a variable; no-restricted-syntax cannot say
// this, because a selector does not follow a variable to its value.

/** @typedef {import('eslint').Rule.Node} Node */

/**
 * The start of a statement in upper case, as all SQL here is written. DELETE, UPDATE and INSERT name
 * routes and buttons too ("DELETE /api/x"), so each needs the word SQL puts after it.
 */
const STATEMENT =
  /^\s*(?:(?:SELECT|REPLACE|WITH)\b|DELETE\s+FROM\b|UPDATE\b[^]*\bSET\b|INSERT\s+(?:INTO|OR)\b)/;
/** The start of a statement that no sentence shares, in any case. */
const PLAIN_STATEMENT =
  /^\s*(?:(?:insert(?:\s+or\s+\w+)?|replace)\s+into\b|update\s+(?:or\s+\w+\s+)?\S+\s+(?:as\s+\S+\s+)?set\b|delete\s+from\b|pragma\b|(?:create|alter|drop)\s+(?:(?:temp|temporary|unique|virtual)\s+)?(?:table|index|view|trigger)\b)/i;
/**
 * A lower-case "select" with a "from" anywhere after it. "select ${n} people from the list" is
 * refused too, although it is a sentence: reword it.
 */
const LOWER_SELECT = /^\s*select\b[^]*\bfrom\b/;
/** "Select" in any case with a list of columns, not of words, before its "from". */
const MIXED_SELECT =
  /^\s*select\s+(?:distinct\s+)?[^\s,]+(?:\s+as\s+[^\s,]+)?(?:\s*,\s*[^\s,]+(?:\s+as\s+[^\s,]+)?)*\s+from\b/i;
/** What tells that a whole text is SQL. */
const WHOLE_STATEMENTS = [STATEMENT, PLAIN_STATEMENT, LOWER_SELECT, MIXED_SELECT];
/**
 * Says whether a whole text is a SQL statement.
 *
 * @param {string} text The text, with nothing left out of it.
 * @returns {boolean} True when it starts like one.
 */
export function isStatementText(text) {
  return WHOLE_STATEMENTS.some((start) => start.test(text));
}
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
 * Says whether a node is a text with .concat() called on it. A list has a .concat() too, so what it
 * is called on must be a text itself.
 *
 * @param {Node} node A node.
 * @returns {node is import('estree').SimpleCallExpression & { callee: import('estree').MemberExpression } & import('eslint').Rule.NodeParentExtension} True for a text's .concat().
 */
function isTextConcat(node) {
  if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return false;
  const { object, property } = node.callee;
  if (property.type !== 'Identifier' || property.name !== 'concat') return false;
  const target = /** @type {Node} */ (object);
  return (
    target.type === 'TemplateLiteral' ||
    (target.type === 'Literal' && typeof target.value === 'string') ||
    isConcatenation(target) ||
    isTextConcat(target)
  );
}

/**
 * Returns the parts a text's .concat() puts together, in order.
 *
 * @param {import('estree').SimpleCallExpression & { callee: import('estree').MemberExpression }} node The call.
 * @returns {Node[]} What it is called on, then its arguments.
 */
function concatParts(node) {
  return /** @type {Node[]} */ ([node.callee.object, ...node.arguments]);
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
  if (isTextConcat(node)) return concatParts(node).flatMap(textsOf);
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
  if (isTextConcat(node)) return concatParts(node).map(wholeText).join('');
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
      const { parent } = node;
      if (parent && isConcatenation(parent)) return;
      if (parent?.type === 'MemberExpression' && isTextConcat(parent.parent)) return;
      if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return;
      const texts = textsOf(node);
      const whole = wholeText(node);
      const isStatement = isStatementText(whole) || texts.some((text) => STATEMENT.test(text));
      const takesList = texts.some((text) => LIST_FOLLOWS.test(text));
      if (isStatement || (takesList && holdsJoin(node, new Set())))
        context.report({ node, messageId: 'joined' });
    };
    return {
      TemplateLiteral: check,
      BinaryExpression: check,
      CallExpression: (node) => {
        if (isTextConcat(node)) check(node);
      },
    };
  },
};
