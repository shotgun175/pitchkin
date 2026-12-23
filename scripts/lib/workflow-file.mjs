// Reads a workflow or a local action written in plain block style, line by line. This is not a YAML
// parser: it knows the few forms this repository uses and reports every other form as a problem, so
// that the workflow lint never passes a file it misread. The forms are one "key: value" or "- item"
// on a line; plain or quoted values; one-line [a, b] lists; and the blocks |, |- and >-.

/** Tabs, control characters, invisible characters and the line breaks only YAML sees. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const DASH_AND_REST = /^( *)(- +)?(.*)$/;
const KEY_AND_REST = /^([A-Za-z_][\w-]*):(?: +(.*)| *)$/;
/** A complete quoted value. A double-quoted one holds no backslash, which could spell a hidden word. */
const QUOTED = /^(?:'(?:[^']|'')*'|"[^"\\]*")(?= *$| +#)/;
const BLOCK = /^(?:\||\|-|>-)$/;
/** The start of a plain value: none of YAML's own signs. */
const PLAIN = /^(?:[^\s\-?:,[\]{}#&*!|>'"%@`]|[-?:](?=[^ ]))/;
const LIST_ITEM = `(?:[\\w./][\\w./*-]*|'[^']*'|"[^"\\\\]*")`;
const ONE_LINE_LIST = new RegExp(`^\\[ *(?:${LIST_ITEM}(?: *, *${LIST_ITEM})*)? *\\]$`);

/**
 * @typedef {object} Entry One "key: value" or one plain list item.
 * @property {number} line Its 1-based line.
 * @property {boolean} item True when the line starts a list item.
 * @property {number} start The column of its dash, or of its key when it has none.
 * @property {number} column The column of its key, or of its dash when it has no key.
 * @property {string} key Its key, or an empty string for a plain list item.
 * @property {string} value Its value as written, without the comment; "|" and the like for a block.
 * @property {string} comment The text of the comment after it.
 * @property {string[]} block The lines of its | or > block, without their indentation.
 * @property {Entry | null} parent The entry it is nested under.
 */

/**
 * @typedef {object} WorkflowFile
 * @property {Entry[]} entries Every entry, in order.
 * @property {string[]} code Every line without its YAML comment; script text stays whole.
 * @property {{ line: number, why: string }[]} problems What could not be read, by 1-based line.
 */

/**
 * Splits a value from the comment after it.
 *
 * @param {string} text What follows a key or a dash.
 * @returns {{ value: string, comment: string }} Both, trimmed.
 */
function splitComment(text) {
  const quoted = QUOTED.exec(text)?.[0] ?? '';
  const hash = ` ${text}`.indexOf(' #', quoted.length);
  if (hash === -1) return { value: text.trim(), comment: '' };
  return { value: text.slice(0, hash).trim(), comment: text.slice(hash + 1).trim() };
}

/**
 * Says why a value cannot be read.
 *
 * @param {string} key Its key, or an empty string for a list item.
 * @param {string} value The value, without its comment.
 * @returns {string | null} The reason, or null when it can.
 */
function valueProblem(key, value) {
  if (value === '') return key === '' ? 'an empty list item' : null;
  if (BLOCK.test(value)) return key === '' ? 'a block as a list item' : null;
  if (QUOTED.test(value) || ONE_LINE_LIST.test(value)) return null;
  if (key === 'permissions' && value === '{}') return null;
  if (/^[|>]/.test(value)) return `the block form ${value}; use |, |- or >-`;
  if (/^\{ *\}$/.test(value)) return `the empty map ${value}; leave the value empty`;
  if (value.startsWith('{'))
    return `the flow map ${value}; write one "key: value" on each line under its key`;
  if (!PLAIN.test(value))
    return `the value ${value}: no anchors, aliases, tags, escapes or lists over several lines; write a plain value, a quoted one or a one-line [a, b] list`;
  if (/:(?: |$)/.test(value)) return `the value ${value}: quote a value that holds a colon`;
  return null;
}

/**
 * Reads a workflow or a local action.
 *
 * @param {string} text The file's text.
 * @returns {WorkflowFile} What it holds and what could not be read.
 */
export function readWorkflow(text) {
  const lines = text.split(/\r?\n/);
  /** @type {Entry[]} */
  const entries = [];
  /** @type {string[]} */
  const code = [];
  /** @type {{ line: number, why: string }[]} */
  const problems = [];
  if (text.includes('\r\n'))
    problems.push({ line: 1, why: 'CRLF line endings; save the file with LF endings' });
  lines.forEach((line, index) => {
    if (INVISIBLE.test(line))
      problems.push({
        line: index + 1,
        why: 'a tab, a control or an invisible character; use plain spaces',
      });
  });

  let index = 0;
  while (index < lines.length) {
    const current = lines[index] ?? '';
    const line = index + 1;
    index += 1;
    if (/^ *(?:#|$)/.test(current)) {
      code.push('');
      continue;
    }
    const [, indent = '', dash = '', afterDash = ''] = DASH_AND_REST.exec(current) ?? [];
    const keyed = KEY_AND_REST.exec(afterDash);
    const key = keyed?.[1] ?? '';
    const { value, comment } = splitComment(keyed ? (keyed[2] ?? '') : afterDash);
    const start = indent.length;
    const column = key === '' ? start : start + dash.length;
    const previous = entries.at(-1) ?? null;

    let why = valueProblem(key, value);
    if (key === '' && dash === '') why = 'a line that is not "key: value" or "- item"';
    else if (previous && previous.value !== '' && start > previous.column)
      why = 'a value that goes on over more than one line';
    else if (previous && previous.value === '' && dash !== '' && start === previous.column)
      why = 'a list that is not indented under its key';
    if (why !== null) {
      problems.push({ line, why });
      code.push(current);
      continue;
    }

    let parent = previous;
    while (parent && parent.column >= start) parent = parent.parent;
    /** @type {string[]} */
    const block = [];
    code.push(`${indent}${dash}${key === '' ? '' : `${key}: `}${value}`);
    if (BLOCK.test(value)) {
      let blockIndent = 0;
      for (; index < lines.length; index += 1) {
        const next = lines[index] ?? '';
        if (/[^ ]/.test(next)) {
          const width = next.length - next.trimStart().length;
          if (width <= column || width < blockIndent) break;
          if (blockIndent === 0) blockIndent = width;
        }
        block.push(next.slice(blockIndent));
        code.push(next);
      }
    }
    entries.push({ line, item: dash !== '', start, column, key, value, comment, block, parent });
  }
  return { entries, code, problems };
}

/**
 * Returns the entries directly under an entry.
 *
 * @param {WorkflowFile} file A read file.
 * @param {Entry | null | undefined} parent The entry; null for the top level, undefined for none.
 * @returns {Entry[]} Its children.
 */
export function childrenOf(file, parent) {
  return file.entries.filter((entry) => entry.parent === parent);
}

/**
 * Returns the values of a list, written as [a, b] or as one "- item" on each line.
 *
 * @param {WorkflowFile} file A read file.
 * @param {Entry} entry The list's key.
 * @returns {string[]} Its values, without quotes.
 */
export function listValues(file, entry) {
  const written = entry.value.startsWith('[')
    ? (entry.value.match(new RegExp(LIST_ITEM, 'g')) ?? [])
    : childrenOf(file, entry).map((child) => child.value);
  return written.map((value) => value.replace(/^(['"])(.*)\1$/, '$2'));
}

/**
 * Splits the entries into list items: the entry at the dash and everything nested in it.
 *
 * @param {WorkflowFile} file A read file.
 * @returns {Entry[][]} The items, outer ones before the ones inside them.
 */
export function listItems({ entries }) {
  return entries.flatMap((first, index) => {
    if (!first.item) return [];
    const next = entries.findIndex((entry, at) => at > index && entry.start <= first.start);
    return [entries.slice(index, next === -1 ? entries.length : next)];
  });
}
