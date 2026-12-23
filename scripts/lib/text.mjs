// Text rules shared by the dash check, commit-lint and pr-metadata (spec 15.3.1 and 15.3.2).
import { extname } from 'node:path';

/** Dash characters the house style forbids, by code point. */
export const FORBIDDEN_DASHES = new Map([
  [0x2012, 'FIGURE DASH'],
  [0x2013, 'EN DASH'],
  [0x2014, 'EM DASH'],
  [0x2015, 'HORIZONTAL BAR'],
  [0x2e3a, 'TWO-EM DASH'],
  [0x2e3b, 'THREE-EM DASH'],
  [0xfe31, 'VERTICAL EM DASH'],
  [0xfe32, 'VERTICAL EN DASH'],
  [0xfe58, 'SMALL EM DASH'],
]);

/** HTML entities that render as an em or en dash. */
const DASH_ENTITY = /&(?:mdash|ndash|#821[12]|#x201[34]);/gi;

/** Extensions that are always binary: the binary list of .gitattributes. */
export const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.pdf',
  '.woff',
  '.woff2',
  '.wasm',
  '.traineddata',
  '.zst',
  '.age',
]);

/**
 * @typedef {object} DashHit
 * @property {number} line 1-based line number.
 * @property {number} column 1-based column, counted in code points.
 * @property {string} what What was found, such as "U+2014 EM DASH".
 */

/**
 * Finds forbidden dashes and dash entities.
 *
 * @param {string} text The text to scan.
 * @returns {DashHit[]} Every hit, in reading order.
 */
export function findDashes(text) {
  /** @type {DashHit[]} */
  const hits = [];
  text.split('\n').forEach((lineText, index) => {
    let column = 0;
    for (const char of lineText) {
      column += 1;
      const code = char.codePointAt(0) ?? 0;
      const name = FORBIDDEN_DASHES.get(code);
      if (name !== undefined) {
        const hex = code.toString(16).toUpperCase().padStart(4, '0');
        hits.push({ line: index + 1, column, what: `U+${hex} ${name}` });
      }
    }
    for (const match of lineText.matchAll(DASH_ENTITY)) {
      const before = lineText.slice(0, match.index ?? 0);
      hits.push({
        line: index + 1,
        column: [...before].length + 1,
        what: `HTML entity ${match[0]}`,
      });
    }
  });
  return hits.sort((a, b) => a.line - b.line || a.column - b.column);
}

/** Phrases that mark tool or AI attribution (spec 15.3.2). */
const ATTRIBUTION = [
  /claude-session\s*:/i,
  /claude\.ai\/code\/session/i,
  /co-authored-by\s*:[^\n]*\b(?:claude|anthropic)\b/i,
  /generated\s+(?:with|by)\s+\[?\s*(?:claude|chatgpt|copilot|gemini|cursor|codex|an?\s+ai\b)/i,
  /noreply@anthropic\.com/i,
];

/**
 * Finds tool or AI attribution.
 *
 * @param {string} text A commit message, title or body.
 * @returns {string[]} The matched snippets, one per pattern that matched.
 */
export function findAttribution(text) {
  return ATTRIBUTION.flatMap((pattern) => {
    const match = pattern.exec(text);
    return match ? [match[0]] : [];
  });
}

/** Marks a Co-authored-by trailer as a tool or a bot rather than a person. */
const NOT_A_PERSON =
  /\[bot\]|\bbot\b|claude|anthropic|copilot|chatgpt|openai|gemini|cursor|codeium|tabnine|devin-ai|aider|codex/i;

/**
 * Returns the Co-authored-by trailers that name a tool or a bot.
 *
 * @param {string} message A commit message or pull request body.
 * @returns {string[]} The offending lines, trimmed.
 */
export function nonPersonCoAuthors(message) {
  return message
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^co-authored-by\s*:/i.test(line) && NOT_A_PERSON.test(line));
}

/**
 * Says whether a file should be read as text: not a declared binary type and no NUL byte early on.
 *
 * @param {string} path The file's path.
 * @param {Uint8Array} bytes The file's content.
 * @returns {boolean} True for text.
 */
export function isText(path, bytes) {
  if (BINARY_EXTENSIONS.has(extname(path).toLowerCase())) return false;
  return !bytes.subarray(0, 8000).includes(0);
}

/**
 * Says whether bytes are valid UTF-8. A Windows-1252 dash is not, and would otherwise be
 * decoded to a replacement character that no dash rule sees.
 *
 * @param {Uint8Array} bytes The file's content.
 * @returns {boolean} True for valid UTF-8.
 */
export function isUtf8Text(bytes) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}
