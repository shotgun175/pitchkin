// The colors of the app, and the only place that a color is written. The build makes the style sheet from
// it, virtual:tokens.css, and the tests hold every pair to the contrast that people need to read it.

export type ThemeName = 'light' | 'dark';

const COLORS = {
  /** The page. */
  bg: ['#F5F7FF', '#14151D'],
  /** Cards, bars and sheets. */
  card: ['#FFFFFF', '#1E2030'],
  /** What cannot be used, and placeholders. */
  sunk: ['#E4E8F7', '#2A2D42'],
  /** An information banner, and the selected row. */
  tint: ['#E4E9FF', '#262B4A'],
  /** A warning banner. */
  warn: ['#FFF3D9', '#3A2F17'],
  /** An error banner. */
  danger: ['#FDECEE', '#3D2226'],
  text: ['#1D2033', '#E8EAF6'],
  /** Secondary text, and the text of what cannot be used. */
  text2: ['#565C78', '#A9AEC6'],
  /** Links, icons, amounts owed to you, and the ring of the focus. */
  accent: ['#2443D6', '#9BAEFF'],
  /** The main button. */
  button: ['#2443D6', '#4361EE'],
  buttonPress: ['#1B34AB', '#3651D4'],
  onButton: ['#FFFFFF', '#FFFFFF'],
  /** The spark button and the tiles of groups. */
  spark: ['#F4A81D', '#F6B53B'],
  sparkPress: ['#E09A12', '#DFA22F'],
  /** Dark in both themes: white on the spark cannot be read. */
  onSpark: ['#1D2033', '#1D2033'],
  /** The border of a spark surface, 1.5 px, without which it is lost on a light page. */
  sparkEdge: ['#A87200', '#F6B53B'],
  /** Amounts you owe, always with words, and the text of an error. */
  owe: ['#C8323C', '#F2907E'],
  /** A button that removes something. */
  dangerButton: ['#C8323C', '#F2907E'],
  dangerPress: ['#A82731', '#E07F6D'],
  onDanger: ['#FFFFFF', '#1D2033'],
  /** The borders of inputs and toggles. */
  control: ['#7A8099', '#767C98'],
  /** The mark: the P and its edge, white on a dark page and in the blues of the app icon on a light one. */
  mark: ['#145386', '#FFFFFF'],
  markEdge: ['#0B3B6C', '#EDF2F7'],
  /** The slices of the mark, with their light and their dark edge. */
  slice: ['#F4A81D', '#F4A81D'],
  sliceLight: ['#F4BE26', '#F4BE26'],
  sliceDark: ['#D77D15', '#D77D15'],
  /** Lines that only decorate; nothing may depend on seeing them. */
  line: ['#DDE2F3', '#2F3348'],
} as const satisfies Record<string, readonly [light: `#${string}`, dark: `#${string}`]>;

export type TokenName = keyof typeof COLORS;

/** Every color by its name and the theme. */
export const TOKENS = Object.fromEntries<Record<ThemeName, `#${string}`>>(
  Object.entries(COLORS).map(([name, [light, dark]]) => [name, { light, dark }]),
) as Record<TokenName, Record<ThemeName, `#${string}`>>;

type Pair = readonly [front: TokenName, back: TokenName];
const on = (front: TokenName, ...backs: TokenName[]): Pair[] => backs.map((back) => [front, back]);

/**
 * Text and what it stands on. Each needs a contrast of 4.5 to 1. Never owe on tint or sunk, where it has
 * 4.37 and 4.32 in the light theme.
 */
export const TEXT_PAIRS: readonly Pair[] = [
  ...on('text', 'bg', 'card', 'tint', 'warn', 'danger'),
  ...on('text2', 'bg', 'card', 'tint', 'warn', 'danger', 'sunk'),
  ...on('accent', 'bg', 'card', 'tint', 'warn', 'danger'),
  ...on('owe', 'bg', 'card', 'danger'),
  ...on('onButton', 'button', 'buttonPress'),
  ...on('onSpark', 'spark', 'sparkPress'),
  ...on('onDanger', 'dangerButton', 'dangerPress'),
];

/** What shows where a thing begins, and what it stands on. Each needs a contrast of 3 to 1. */
export const EDGE_PAIRS: readonly Pair[] = [
  ...on('control', 'bg', 'card'),
  ...on('sparkEdge', 'bg', 'card'),
  ...on('accent', 'bg', 'card'),
  ...on('button', 'bg', 'card'),
  ...on('mark', 'bg', 'card'),
];

/** The relative luminance of a color, as WCAG 2.2 defines it. */
function luminance(color: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const share = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/**
 * Measures the contrast of two colors, as WCAG 2.2 does.
 *
 * @param a A color such as "#1D2033".
 * @param b The other one.
 * @returns From 1, the same, to 21, black on white.
 */
export function contrast(a: string, b: string): number {
  const [one, other] = [luminance(a), luminance(b)];
  return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05);
}

/**
 * Writes the colors as custom properties. The page follows the phone until a person chooses a theme, which
 * sets data-theme on the root element.
 *
 * @returns The style sheet.
 */
export function tokensCss(): string {
  const block = (selector: string, theme: ThemeName): string => {
    const colors = Object.entries(TOKENS).map(([name, values]) => `--${name}: ${values[theme]};`);
    return `${selector} {\n  ${[`color-scheme: ${theme};`, ...colors].join('\n  ')}\n}\n`;
  };
  return [
    block(':root', 'light'),
    `@media (prefers-color-scheme: dark) {\n${block(':root', 'dark')}}\n`,
    block(':root[data-theme="light"]', 'light'),
    block(':root[data-theme="dark"]', 'dark'),
  ].join('');
}
