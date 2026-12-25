import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  contrast,
  EDGE_PAIRS,
  TEXT_PAIRS,
  TOKENS,
  tokensCss,
  type ThemeName,
  type TokenName,
} from '../../src/lib/ui/tokens.ts';

const SOURCES = 'apps/web/src';
const PACKAGE = 'node_modules/@fontsource-variable/bricolage-grotesque';
const THEMES: ThemeName[] = ['light', 'dark'];
/** A color of 3, 4, 6 or 8 hex digits; a private field, a link or a name such as #secret is none. */
const HEX = /(?<![\w&])#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})(?![\w-])/gi;

const ratio = ([front, back]: readonly [TokenName, TokenName], theme: ThemeName): number =>
  contrast(TOKENS[front][theme], TOKENS[back][theme]);
/** The pairs that are under a ratio, and the lowest of all. */
const judge = (
  pairs: readonly (readonly [TokenName, TokenName])[],
  theme: ThemeName,
  least: number,
) => {
  const all = pairs.map((pair) => ({ pair: pair.join(' on '), ratio: ratio(pair, theme) }));
  return {
    under: all.filter((one) => !(one.ratio >= least)),
    lowest: all.sort((one, other) => one.ratio - other.ratio)[0],
  };
};

describe('the contrast of the colors', () => {
  it('is measured as WCAG does', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrast('#FFFFFF', '#000000')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#777777')).toBe(1);
    // The best known edge case: the lightest gray on white that passes, and the next one.
    expect(contrast('#767676', '#FFFFFF')).toBeCloseTo(4.54, 2);
    expect(contrast('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2);
  });

  // axe cannot tell what lies behind that letter, so the sweep of the screens lets it pass.
  it.each(THEMES)('lets the letter of a tile be read on the slice too, theme %s', (theme) => {
    const tile = readFileSync(`${SOURCES}/lib/ui/Tile.svelte`, 'utf8');
    const share = /color-mix\(in srgb, var\(--onSpark\) (\d+)%, transparent\)/.exec(tile)?.[1];
    const [front, back] = [TOKENS.onSpark[theme], TOKENS.spark[theme]];
    const mixed = [1, 3, 5].map((at) => {
      const [over, under] = [front, back].map((color) =>
        Number.parseInt(color.slice(at, at + 2), 16),
      );
      const part = Number(share) / 100;
      return Math.round((over ?? 0) * part + (under ?? 0) * (1 - part))
        .toString(16)
        .padStart(2, '0');
    });
    expect(contrast(front, `#${mixed.join('')}`)).toBeGreaterThanOrEqual(4.5);
  });

  it('covers every pair that is used', () => {
    const on = (front: TokenName, ...backs: TokenName[]) => backs.map((back) => [front, back]);
    const fronts: TokenName[] = ['text', 'text2', 'accent'];
    expect([...TEXT_PAIRS].sort()).toEqual(
      [
        ...fronts.flatMap((front) => on(front, 'bg', 'card', 'tint', 'warn', 'danger')),
        ...on('owe', 'bg', 'card', 'danger'),
        ...on('text2', 'sunk'),
        ...on('onButton', 'button', 'buttonPress'),
        ...on('onSpark', 'spark', 'sparkPress'),
        ...on('onDanger', 'dangerButton', 'dangerPress'),
      ].sort(),
    );
    const edges: TokenName[] = ['control', 'sparkEdge', 'accent', 'button', 'mark'];
    expect([...EDGE_PAIRS].sort()).toEqual(edges.flatMap((edge) => on(edge, 'bg', 'card')).sort());
  });

  it('has no pair for owe on tint or sunk, where it is too weak', () => {
    for (const back of ['tint', 'sunk'] as const) {
      expect(TEXT_PAIRS).not.toContainEqual(['owe', back]);
      expect(ratio(['owe', back], 'light')).toBeLessThan(4.5);
    }
  });

  it.each<[ThemeName, string, number]>([
    ['light', 'owe on danger', 4.63],
    ['dark', 'onButton on button', 5.02],
  ])('is at least 4.5 to 1 for text in the %s theme', (theme, pair, lowest) => {
    const found = judge(TEXT_PAIRS, theme, 4.5);
    expect(found.under).toEqual([]);
    expect(found.lowest?.pair).toBe(pair);
    expect(found.lowest?.ratio).toBeCloseTo(lowest, 2);
  });

  it.each(THEMES)('is at least 3 to 1 for edges in the %s theme', (theme) => {
    expect(EDGE_PAIRS.length).toBeGreaterThan(0);
    expect(judge(EDGE_PAIRS, theme, 3).under).toEqual([]);
  });

  it('is 8.01 for the text on the spark, and 3.21 for the weakest edge', () => {
    expect(ratio(['onSpark', 'spark'], 'light').toFixed(2)).toBe('8.01');
    const found = judge(EDGE_PAIRS, 'dark', 3);
    expect(found.lowest?.pair).toBe('button on card');
    expect(found.lowest?.ratio).toBeCloseTo(3.21, 2);
  });
});

describe('the colors', () => {
  it.each<[TokenName, string, string]>([
    ['bg', '#F5F7FF', '#14151D'],
    ['card', '#FFFFFF', '#1E2030'],
    ['button', '#2443D6', '#4361EE'],
    ['accent', '#2443D6', '#9BAEFF'],
    ['spark', '#F4A81D', '#F6B53B'],
    ['onSpark', '#1D2033', '#1D2033'],
    ['owe', '#C8323C', '#F2907E'],
  ])('keep the locked value of %s', (name, light, dark) => {
    expect(TOKENS[name]).toEqual({ light, dark });
  });

  it('become custom properties: by the phone, and by the choice of the person over it', () => {
    const css = tokensCss();
    const blocks = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].map(([, name = '', body = '']) => ({
      name: name.trim(),
      body,
    }));
    expect(blocks.map(({ name }) => name)).toEqual([
      ':root',
      ':root',
      ':root[data-theme="light"]',
      ':root[data-theme="dark"]',
    ]);
    expect(css.match(/@media[^{]+/g)).toEqual(['@media (prefers-color-scheme: dark) ']);
    for (const [index, theme] of (['light', 'dark', 'light', 'dark'] as const).entries()) {
      const body = blocks[index]?.body ?? '';
      expect(body).toContain(`color-scheme: ${theme};`);
      for (const [name, values] of Object.entries(TOKENS))
        expect(body, name).toContain(`--${name}: ${values[theme]};`);
    }
  });

  it('of the page before the app are the same', () => {
    const css = readFileSync('apps/web/static/base.css', 'utf8').toUpperCase();
    const [light = '', dark = ''] = css.split('@MEDIA');
    for (const [part, theme] of [
      [light, 'light'],
      [dark, 'dark'],
    ] as const) {
      expect(part).toContain(`BACKGROUND: ${TOKENS.bg[theme]};`);
      expect(part).toContain(` COLOR: ${TOKENS.text[theme]};`);
    }
    expect(css.match(HEX)).toHaveLength(4);
  });

  it('of the bar around the page are the background', () => {
    const html = readFileSync(`${SOURCES}/app.html`, 'utf8');
    const bars = [...html.matchAll(/name="theme-color" content="([^"]+)" media="[^"]*: (\w+)\)"/g)];
    expect(bars.map(([, color, theme]) => [theme, color])).toEqual([
      ['light', TOKENS.bg.light],
      ['dark', TOKENS.bg.dark],
    ]);
    expect(html.match(HEX)).toHaveLength(2);
  });

  it('are written nowhere else', () => {
    // app.html is read before any style, and the test above holds it to the tokens.
    const others = readdirSync(SOURCES, { recursive: true, encoding: 'utf8' })
      .map((name) => name.replaceAll('\\', '/'))
      .filter((name) => !['lib/ui/tokens.ts', 'app.html'].includes(name))
      .filter((name) => statSync(`${SOURCES}/${name}`).isFile());
    expect(others).toContain('app.css');
    const found = others.flatMap((name) =>
      [...readFileSync(`${SOURCES}/${name}`, 'utf8').matchAll(HEX)].map(
        ([hex]) => `${name} ${hex}`,
      ),
    );
    expect(found).toEqual([]);
  });

  it('are told from other texts with a #', () => {
    const text = '#fff #1D2033 #1d203380 #abcd; a#b #secret this.#face1 #add-me &#123; #12345 #{';
    expect(text.match(HEX)).toEqual(['#fff', '#1D2033', '#1d203380', '#abcd']);
  });
});

describe('the sizes', () => {
  /** Reads the sizes of a part of the style sheet in px, where the root has a given size. */
  const sizes = (css: string, root: number): [string, number][] =>
    [...css.matchAll(/--size-([a-z]+): (?:min\()?([\d.]+)rem/g)].map(([, name = '', rem = '']) => [
      name,
      Math.round(Number.parseFloat(rem) * root * 100) / 100,
    ]);

  it('are the same where the phone gives the root 17 px', () => {
    const css = readFileSync(`${SOURCES}/app.css`, 'utf8');
    const [plain = '', apple = ''] = css.split('@supports (font: -apple-system-body)');
    expect(sizes(plain, 16)).toEqual([
      ['small', 14],
      ['body', 17],
      ['heading', 24],
      ['title', 32],
      ['tab', 12],
    ]);
    expect(sizes(apple, 17)).toEqual(sizes(plain, 16));
    // A Mac knows the font too, and gives it 13 px.
    expect(apple).toMatch(/^ and \(-webkit-touch-callout: none\) \{/);
  });
});

describe('the font', () => {
  const css = readFileSync(`${SOURCES}/app.css`, 'utf8');
  const files = [...css.matchAll(/url\('([^']+)'\)/g)].map(([, path = '']) => path);

  it('comes in two files of the package, each under 60 KB', () => {
    expect(files.map((path) => path.split('/').at(-1)).sort()).toEqual([
      'bricolage-grotesque-latin-ext-wght-normal.woff2',
      'bricolage-grotesque-latin-wght-normal.woff2',
    ]);
    for (const path of files)
      expect(statSync(`node_modules/${path}`).size, path).toBeLessThan(61_440);
  });

  it('covers in each file the letters that the package gives it', () => {
    const ranges = (text: string): Map<string, string> =>
      new Map(
        [...text.matchAll(/@font-face\s*\{([^}]+)\}/g)].map(([, face = '']) => [
          /grotesque-([\w-]+)-wght/.exec(face)?.[1] ?? '',
          (/unicode-range:([^;]+);/.exec(face)?.[1] ?? '').replace(/\s/g, '').toUpperCase(),
        ]),
      );
    const theirs = ranges(readFileSync(`${PACKAGE}/index.css`, 'utf8'));
    const ours = ranges(css);
    expect([...ours.keys()].sort()).toEqual(['latin', 'latin-ext']);
    for (const [name, range] of ours) expect(range, name).toBe(theirs.get(name));
  });

  it('ships with its license', () => {
    const license = readFileSync('apps/web/static/fonts/OFL.txt', 'utf8');
    expect(license).toBe(readFileSync(`${PACKAGE}/LICENSE`, 'utf8').replaceAll('\r\n', '\n'));
    expect(license).toContain('SIL Open Font License, Version 1.1');
    const notices = readFileSync('THIRD_PARTY_NOTICES.md', 'utf8');
    for (const word of ['Bricolage Grotesque', 'SIL Open Font License 1.1', 'fonts/OFL.txt'])
      expect(notices).toContain(word);
    expect(notices).toContain('@fontsource-variable/bricolage-grotesque');
  });
});
