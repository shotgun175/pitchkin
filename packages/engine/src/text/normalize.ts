/** Grapheme limits of spec 7.11, shared by the phone and the Worker. */
export const LIMITS = {
  groupName: 60,
  seatName: 40,
  displayName: 40,
  contactName: 40,
  household: 30,
  description: 120,
  item: 80,
  note: 2000,
  comment: 1000,
  passkeyLabel: 40,
  merchant: 80,
} as const;

/** At most this many lines from one scan (spec 7.11). */
export const MAX_SCANNED_LINES = 100;

/** At most this many seats in one group: a balance for each seat and currency must keep groups.balances far below D1's 2,000,000 byte row. */
export const MAX_GROUP_SEATS = 200;

/** At most this many currencies with a balance in one group: with the seat cap it keeps groups.balances far below D1's 2,000,000 byte row. */
export const MAX_GROUP_CURRENCIES = 20;

/** Notes and comments keep at most this many line feeds; later ones become spaces (spec 7.11). */
export const MAX_LINE_FEEDS = 50;

/** One line of text (names, descriptions, items) or several (notes, comments). */
export type TextKind = 'line' | 'multiline';

/** Bidi controls (U+202A to U+202E, U+2066 to U+2069, U+200E, U+200F, U+061C) and U+200B, U+2060, U+FEFF, U+180E. */
const STRIPPED =
  /[\u{202A}-\u{202E}\u{2066}-\u{2069}\u{200E}\u{200F}\u{61C}\u{200B}\u{2060}\u{FEFF}\u{180E}]/gu;

/** A combining mark; at most three may follow one another. */
const MARK = /^\p{M}$/u;

/**
 * A run of marks past its first 30, the most Unicode's Stream-Safe Text Format allows. NFC sorts
 * each run of marks in time that grows with the square of its length, so a hostile run is cut
 * before NFC sees it. No real text comes near 30, and at most three marks stay in the end.
 */
const EXCESS_MARKS = /(\p{M}{30})\p{M}+/gu;

/** Runs of spaces of any width, for one-line text. */
const SPACES = /\p{Zs}+/gu;

/**
 * The waving black flag that opens an emoji tag sequence, the first code point of the tag block
 * (U+E0001, the language tag, sits below the tags a flag uses), the tag range a flag uses, and the
 * cancel tag that closes it.
 */
const BLACK_FLAG = 0x1f3f4;
const TAG_BLOCK_FIRST = 0xe0000;
const TAG_FIRST = 0xe0020;
const TAG_LAST = 0xe007e;
const CANCEL_TAG = 0xe007f;

/** Says whether a code point is a C0 or C1 control or DEL, other than the line feed. */
function isControl(code: number): boolean {
  return (code <= 0x1f && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
}

/** Says whether a character is a tag character other than the cancel tag. */
function isTag(char: string): boolean {
  const code = char.codePointAt(0) as number;
  return code >= TAG_FIRST && code <= TAG_LAST;
}

/**
 * Removes unpaired surrogates, controls and tag characters outside flag sequences, one code point
 * at a time. A flag sequence is the black flag, one or more tags, then the cancel tag.
 */
function stripCodePoints(text: string): string {
  const chars = [...text];
  let out = '';
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index] as string;
    const code = char.codePointAt(0) as number;
    if ((code >= 0xd800 && code <= 0xdfff) || isControl(code)) continue;
    if (code >= TAG_BLOCK_FIRST && code <= CANCEL_TAG) continue;
    out += char;
    if (code !== BLACK_FLAG) continue;
    let end = index + 1;
    while (end < chars.length && isTag(chars[end] as string)) end += 1;
    if (end > index + 1 && chars[end] === String.fromCodePoint(CANCEL_TAG)) {
      out += chars.slice(index + 1, end + 1).join('');
      index = end;
    }
  }
  return out;
}

/**
 * Keeps at most three combining marks in a row. U+200C and U+200D stay in the text but do not
 * end a run, so a joiner between marks cannot stack them without limit.
 */
function limitMarks(text: string): string {
  let out = '';
  let run = 0;
  for (const char of text) {
    const mark = MARK.test(char);
    if (mark) run += 1;
    else if (char !== '\u{200C}' && char !== '\u{200D}') run = 0;
    if (!mark || run <= 3) out += char;
  }
  return out;
}

/** Keeps the first MAX_LINE_FEEDS line feeds and turns later ones into spaces. */
function limitLineFeeds(text: string): string {
  let seen = 0;
  return text.replace(/\n/g, () => {
    seen += 1;
    return seen <= MAX_LINE_FEEDS ? '\n' : ' ';
  });
}

/**
 * Normalizes typed text the same way on the phone and in the Worker (spec 7.11, M22). Line breaks
 * become spaces in one-line text and line feeds in notes and comments; tab, vertical tab and form
 * feed become spaces; other C0 and C1 controls, DEL, unpaired surrogates, bidi controls, U+200B,
 * U+2060, U+FEFF, U+180E and tag characters outside flag sequences are removed (U+200C and U+200D
 * stay); then runs of marks cut to 30 and NFC; then at most three combining marks in a row. One-line text then has its runs of
 * spaces collapsed and is trimmed; multi-line text is trimmed and keeps at most 50 line feeds.
 * Running it twice gives the same result. An empty result means the text is not valid.
 */
export function normalizeText(input: string, kind: TextKind): string {
  const breaks = kind === 'line' ? ' ' : '\n';
  let text = input.replace(/\r\n|[\r\n\u{2028}\u{2029}]/gu, breaks).replace(/[\t\v\f]/gu, ' ');
  text = stripCodePoints(text.replace(STRIPPED, ''));
  text = limitMarks(text.replace(EXCESS_MARKS, '$1').normalize('NFC'));
  return kind === 'line' ? text.replace(SPACES, ' ').trim() : limitLineFeeds(text.trim());
}

/** Text with nothing to see: spaces, combining marks, default-ignorable characters (U+200D, U+3164, U+00AD) and the braille blank. */
const BLANK = /^[\p{White_Space}\p{M}\p{Default_Ignorable_Code_Point}\u{2800}]*$/u;

/** Says whether normalized text shows nothing; such text is not valid, like empty text (spec 7.11). */
export function isBlank(text: string): boolean {
  return BLANK.test(text);
}

/**
 * The most UTF-16 code units a limit allows per grapheme. Graphemes do not bound size: one
 * grapheme can hold any number of joined code points. The longest emoji sequences in use take 15
 * units, so 16 leaves every real name alone.
 */
export const UNITS_PER_GRAPHEME = 16;

let segmenter: Intl.Segmenter | null = null;

/** Counts graphemes with Intl.Segmenter, as every length limit does (spec 7.11). */
export function graphemeCount(text: string): number {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return Array.from(segmenter.segment(text)).length;
}
