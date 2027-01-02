import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import 'virtual:tokens.css';
import '../../src/app.css';
import base from '../../static/base.css?url';
import { TOKENS } from '../../src/lib/ui/tokens.ts';

const root = document.documentElement;
/** Writes a color of the tokens as the browser gives it back. */
const rgb = (hex: string): string =>
  `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;
const style = (element: Element): CSSStyleDeclaration => getComputedStyle(element);
/** Adds an element to the page. */
function add<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = 'Amount',
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.textContent = text;
  document.body.append(element);
  return element;
}

beforeAll(async () => {
  // As in the page itself, where base.css comes after the styles of the app.
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = base;
  const loaded = new Promise((done, fail) => {
    link.addEventListener('load', done);
    link.addEventListener('error', fail);
  });
  document.head.append(link);
  await loaded;
});
beforeEach(() => {
  document.body.replaceChildren();
});
afterEach(() => {
  delete root.dataset['theme'];
  root.style.fontSize = '';
});

describe('the theme', () => {
  it('is the one of the phone without a choice', () => {
    const theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    expect(style(root).backgroundColor).toBe(rgb(TOKENS.bg[theme]));
    expect(style(root).colorScheme).toBe(theme);
  });

  it.each(['light', 'dark'] as const)('is %s when a person chose it', (theme) => {
    root.dataset['theme'] = theme;
    expect(style(root).backgroundColor).toBe(rgb(TOKENS.bg[theme]));
    expect(style(document.body).color).toBe(rgb(TOKENS.text[theme]));
    expect(style(root).colorScheme).toBe(theme);
  });
});

describe('the letters', () => {
  it('of headings and amounts come from the font of the app, the rest from the phone', async () => {
    const amount = add('span');
    amount.className = 'amount';
    for (const element of [add('h1'), add('h2'), amount])
      expect(style(element).fontFamily).toMatch(/^"?Bricolage Grotesque Variable"?, system-ui/);
    for (const element of [add('p'), add('button'), add('input')])
      expect(style(element).fontFamily).toMatch(/^system-ui/);
    for (const text of ['a', '\u{17C}']) {
      const faces = await document.fonts.load("800 16px 'Bricolage Grotesque Variable'", text);
      expect(faces.map((face) => [face.status, face.weight, face.display])).toEqual([
        ['loaded', '200 800', 'swap'],
      ]);
    }
  });

  it('of a long name break in a row too, beside an amount', () => {
    const row = add('div', '');
    // Through the object of the style, which the policy lets pass.
    Object.assign(row.style, { display: 'flex', width: '300px' });
    const [name, amount] = [document.createElement('span'), document.createElement('span')];
    name.textContent = 'a'.repeat(200);
    amount.textContent = '$5.00';
    row.append(name, amount);
    expect(row.scrollWidth).toBe(300);
    row.remove();
  });

  it('grow with the size that the phone asks for', () => {
    const sizes = (): string[] =>
      [add('p'), add('small'), add('h2'), add('h1')].map((element) => style(element).fontSize);
    expect(sizes()).toEqual(['17px', '14px', '24px', '32px']);
    root.style.fontSize = '200%';
    expect(sizes()).toEqual(['34px', '28px', '48px', '64px']);
  });
});

it('gives the corners and the steps of space', () => {
  const read = (name: string): string => style(root).getPropertyValue(name).trim();
  expect([read('--radius-card'), read('--radius-control')]).toEqual(['18px', '12px']);
  expect([1, 2, 3, 4, 5, 6].map((step) => read(`--space-${step}`))).toEqual(
    [4, 8, 12, 16, 24, 32].map((size) => `${size}px`),
  );
});

it('shows where the focus is', () => {
  root.dataset['theme'] = 'light';
  const input = add('input');
  input.focus();
  expect(input.matches(':focus-visible')).toBe(true);
  expect(style(input)).toMatchObject({
    outlineStyle: 'solid',
    outlineWidth: '3px',
    outlineOffset: '2px',
    outlineColor: rgb(TOKENS.accent.light),
  });
});

it('turns off every movement for a person who asks for less', () => {
  const rules = [...document.styleSheets]
    .flatMap((sheet) => [...sheet.cssRules])
    .filter((rule) => rule instanceof CSSMediaRule)
    .filter((rule) => rule.conditionText.includes('prefers-reduced-motion: reduce'));
  expect(rules).toHaveLength(1);
  const [inner] = rules[0]?.cssRules ?? [];
  if (!(inner instanceof CSSStyleRule)) throw new Error('there is no rule for less movement');
  expect(inner.selectorText).toBe('*, ::before, ::after');
  // The browser of the tests asks for no less movement, so the rule is tried without its condition.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(
    `@keyframes turn { to { rotate: 1turn } } p { animation: turn 9s infinite; transition: all 9s }`,
  );
  sheet.insertRule(inner.cssText, sheet.cssRules.length);
  document.adoptedStyleSheets = [sheet];
  const moving = add('p');
  expect(moving.getAnimations()).toEqual([]);
  expect(style(moving).transitionDuration).toBe('0s');
  sheet.deleteRule(sheet.cssRules.length - 1);
  expect(moving.getAnimations()).toHaveLength(1);
  document.adoptedStyleSheets = [];
});
