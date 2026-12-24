/**
 * A text that somebody sends to do harm. `line` is what is left of it in one line, when that is not
 * longer than the field takes; null when nothing is left to see, which every field refuses.
 */
export type HostileText = {
  readonly what: string;
  readonly text: string;
  readonly line: string | null;
};

/** Makes the entry of a text that stays as it is. */
const kept = (what: string, text: string): HostileText => ({ what, text, line: text });

/**
 * Hostile texts for every text field: markup, quotes of other languages, control and direction
 * characters, halves of surrogate pairs, text that shows nothing, and far too long ones. All of them
 * are data: whatever is stored is shown as text, never run. Characters that a reader would not see, or
 * that would turn a line around, are code point escapes.
 */
export const HOSTILE_TEXT: readonly HostileText[] = [
  kept('a script tag', '<script>alert(1)</script>'),
  kept('the end of a script', '</script><b>x'),
  kept('an image that fails', '<img src=x onerror=a()>'),
  kept('an attribute broken out of', '" onfocus=a() x="'),
  kept('an entity', '&lt;b&gt;&#x41;'),
  kept('a script address', 'javascript:alert(1)'),
  kept('a template', '{{a}}${b}<%= c %>'),
  kept('the end of a statement', "'); DROP TABLE seats;--"),
  kept('the end of a JSON text', '"},{"k":"group.delete'),
  kept('a formula of a spreadsheet', '=HYPERLINK("//x","y")'),
  kept('a name of every object', '__proto__'),
  kept('a word of the code', 'null'),
  {
    what: 'a second line of a header',
    text: 'Ana\r\nSet-Cookie: a=b',
    line: 'Ana Set-Cookie: a=b',
  },
  { what: 'line separators', text: 'Ana\u{2028}Bo\u{2029}Cy', line: 'Ana Bo Cy' },
  { what: 'a zero byte', text: 'Ana\u{0}Bo', line: 'AnaBo' },
  { what: 'colors of a terminal', text: '\u{1B}[31mAna\u{1B}[0m', line: '[31mAna[0m' },
  { what: 'late control characters', text: 'A\u{7F}n\u{85}a\u{9B}', line: 'Ana' },
  { what: 'a turned direction', text: 'Ana \u{202E}gpj.exe', line: 'Ana gpj.exe' },
  { what: 'an isolate left open', text: '\u{2067}Ana\u{2066}', line: 'Ana' },
  { what: 'marks of direction', text: '\u{200F}Ana\u{200E}\u{61C}', line: 'Ana' },
  { what: 'a high half alone', text: 'Ana\u{D83C}', line: 'Ana' },
  { what: 'a low half alone', text: '\u{DF3B}Ana', line: 'Ana' },
  { what: 'two halves the wrong way round', text: 'A\u{DF3B}\u{D83C}na', line: 'Ana' },
  { what: 'halves that meet once a character goes', text: 'A\u{D83C}\u{200B}\u{DF3B}', line: 'A' },
  { what: 'zero width inside a name', text: 'A\u{200B}n\u{2060}a\u{FEFF}', line: 'Ana' },
  { what: 'letters hidden in tags', text: 'Ana\u{E0042}\u{E006F}', line: 'Ana' },
  { what: 'a name in parts', text: 'Ame\u{301}lie', line: 'Am\u{E9}lie' },
  { what: 'a tower of marks', text: `Z${'\u{316}'.repeat(200)}`, line: 'Z\u{316}\u{316}\u{316}' },
  { what: 'spaces of every width', text: '\u{3000} Ana\u{A0}\t \u{2003}Bo ', line: 'Ana Bo' },
  kept('an emoji of several', '\u{1F468}\u{200D}\u{1F373}'),
  { what: 'nothing', text: '', line: null },
  { what: 'only spaces', text: ' \t\r\n\u{3000}', line: null },
  { what: 'only control characters', text: '\u{0}\u{1}\u{1B}\u{7F}', line: null },
  { what: 'only zero width', text: '\u{200B}\u{2060}\u{FEFF}\u{200B}', line: null },
  { what: 'only joiners', text: '\u{200D}\u{200C}\u{200D}', line: null },
  { what: 'only direction', text: '\u{202E}\u{2066}\u{2069}', line: null },
  { what: 'only halves', text: '\u{D800}\u{DBFF}', line: null },
  { what: 'only blank letters', text: '\u{3164}\u{115F}\u{2800}', line: null },
  kept('a name of 3,000 letters', 'N'.repeat(3_000)),
  kept('a text of 100,000 letters', 'T'.repeat(100_000)),
  kept('10,000 families', '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}'.repeat(10_000)),
];
