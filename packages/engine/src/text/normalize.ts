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

/**
 * Characters that show nothing, which would let two people have names that look the same: bidi
 * controls (U+202A to U+202E, U+2066 to U+2069, U+200E, U+200F, U+061C), then U+200B, U+2060,
 * U+FEFF and U+180E, the soft hyphen, the grapheme joiner, the Hangul fillers, two Khmer vowel
 * signs that are never drawn, invisible math and deprecated format characters, annotation,
 * shorthand and musical controls, the code points Unicode keeps free for more of these (U+2065,
 * U+FFF0 to U+FFF8), and the rest of the tag block. Variation selectors (U+FE00 to
 * U+FE0F, U+E0100 to U+E01EF), U+200C and U+200D stay, because emoji and several scripts need
 * them. NFC neither makes any of these nor takes one apart, so removing them once, before it, is
 * enough.
 */
const STRIPPED =
  /[\u{34F}\u{17B4}\u{17B5}\u{AD}\u{61C}\u{115F}\u{1160}\u{180E}\u{200B}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2060}-\u{206F}\u{3164}\u{FEFF}\u{FFA0}\u{FFF0}-\u{FFFB}\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0080}-\u{E00FF}\u{E01F0}-\u{E0FFF}]/gu;

/** Half a UTF-16 pair without its other half; in a pattern with the u flag, whole pairs never match. */
const LONE_SURROGATE = /[\u{D800}-\u{DFFF}]/gu;

/** A combining mark; at most three may follow one another. */
const MARK = /^\p{M}$/u;

/**
 * A run of marks past its first 30, the most Unicode's Stream-Safe Text Format allows. NFC sorts
 * each run of marks in time that grows with the square of its length, so a hostile run is cut
 * before NFC sees it. No real text comes near 30, and at most three marks stay in the end. The
 * pattern takes every run whole, a short one too: one that needs 30 marks would look again from each
 * mark of a run that is not longer.
 */
const EXCESS_MARKS = /(\p{M}{1,30})\p{M}*/gu;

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
 * Removes controls and tag characters outside flag sequences, one code point at a time. A flag
 * sequence is the black flag, one or more tags, then the cancel tag.
 */
function stripCodePoints(text: string): string {
  const chars = [...text];
  let out = '';
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index] as string;
    const code = char.codePointAt(0) as number;
    if (isControl(code)) continue;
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
 * become spaces in one-line text and line feeds in notes and comments; tab, vertical tab, form feed
 * and the blank braille pattern (U+2800) become spaces; other C0 and C1 controls, DEL, unpaired
 * surrogates, bidi controls and the other invisible characters of STRIPPED, and tag characters
 * outside flag sequences are removed (variation selectors, U+200C and U+200D stay); then runs of
 * marks are cut to 30 and NFC runs; then at most three combining marks stay in a row. One-line text
 * then has its runs of spaces collapsed and is trimmed; multi-line text is trimmed and keeps at most
 * 50 line feeds. Unpaired surrogates go first, so that no later removal can join two halves.
 * Running it twice gives the same result. An empty result means the text is not valid.
 */
export function normalizeText(input: string, kind: TextKind): string {
  const breaks = kind === 'line' ? ' ' : '\n';
  let text = input
    .replace(LONE_SURROGATE, '')
    .replace(/\r\n|[\r\n\u{2028}\u{2029}]/gu, breaks)
    .replace(/[\t\v\f\u{2800}]/gu, ' ');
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
 * The most bytes of UTF-8 a limit allows for each grapheme. Graphemes do not bound size: one can hold
 * any number of joined code points. A line has room for emoji with skin tones and flags (8 bytes) as
 * long as its limit; notes and comments have room for as many letters of any script (at most 4).
 */
export const BYTES_PER_GRAPHEME: Readonly<Record<TextKind, number>> = { line: 16, multiline: 4 };

/** Counts the bytes of a text in UTF-8, as it is sent and stored; half a surrogate pair counts 3. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.codePointAt(index) as number;
    if (code > 0xffff) index += 1;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

let segmenter: Intl.Segmenter | null = null;

/** Counts graphemes with Intl.Segmenter, as every length limit does (spec 7.11). */
export function graphemeCount(text: string): number {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return Array.from(segmenter.segment(text)).length;
}
