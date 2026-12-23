/**
 * Invented first names that stress the UI and Intl (spec 12.11): Latin names with marks;
 * Cyrillic, Arabic, Hebrew and Chinese; a 40-grapheme name; an emoji; a zero-width joiner; a
 * single letter. No public figures. Non-ASCII letters are code point escapes, so every source
 * file stays ASCII.
 */
export const NAMES: readonly string[] = [
  'Ana',
  'Bruno',
  'Chlo\u{E9}',
  'D\u{E1}rio',
  '\u{C9}lodie',
  'Fatou',
  'G\u{FC}l\u{15F}en',
  'H\u{E5}kon',
  'I\u{F1}aki',
  'J\u{F3}zef',
  'Kalinda',
  'Noor',
  'Ari',
  '\u{41C}\u{438}\u{440}\u{43E}\u{43D}', // Miron, in Cyrillic
  '\u{41E}\u{43B}\u{435}\u{441}\u{44F}', // Olesya, in Cyrillic
  '\u{633}\u{644}\u{645}\u{649}', // Salma, in Arabic
  '\u{643}\u{631}\u{64A}\u{645}', // Karim, in Arabic
  '\u{5E0}\u{5D5}\u{5E2}\u{5D4}', // Noa, in Hebrew
  '\u{5D0}\u{5D9}\u{5EA}\u{5D9}', // Itai, in Hebrew
  '\u{5C0F}\u{96E8}', // Xiaoyu, in Chinese
  '\u{660E}\u{8F69}', // Mingxuan, in Chinese
  'Maximiliana Rosalind Octavia Fairweather', // exactly 40 graphemes, the seat-name limit
  'Sam \u{1F33B}', // with an emoji
  'Kai \u{1F468}\u{200D}\u{1F373}', // with a zero-width joiner sequence
  'Q', // a single letter
];

/** The invented group names of spec 12.11. */
export const GROUP_NAMES: readonly string[] = [
  'Lakeside cabin weekend',
  'Maple Street flat',
  'Spring tea trip',
  'Book club',
  'Gulf conference',
];
