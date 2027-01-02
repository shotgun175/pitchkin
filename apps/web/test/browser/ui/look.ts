// The look of the app for the tests of its components, with what they share.
import 'virtual:tokens.css';
import '../../../src/app.css';
import '../../../static/base.css';
import { createRawSnippet, type Snippet } from 'svelte';
import { expect } from 'vitest';
import type { ThemeName } from '../../../src/lib/ui/tokens.ts';

export const THEMES: readonly ThemeName[] = ['light', 'dark'];
const root = document.documentElement;

/** Makes the content of a component from HTML that is written in a test. */
export const html = (source: string): Snippet => createRawSnippet(() => ({ render: () => source }));
/** Makes the content of a component from words. */
export const words = (text: string): Snippet => html(`<span>${text}</span>`);

export function useTheme(theme: ThemeName): void {
  root.dataset['theme'] = theme;
}

/** Takes back whatever a test set on the page. */
export function resetPage(): void {
  delete root.dataset['theme'];
  root.removeAttribute('style');
}

/** Finds an element that a test needs. */
export function find<T extends HTMLElement = HTMLElement>(container: Element, selector: string): T {
  const element = container.querySelector<T>(selector);
  if (element === null) throw new Error(`there is no ${selector}`);
  return element;
}

/** Says whether an element is there for people, and not only for a password manager. */
const isForPeople = (element: Element): boolean => element.closest('[aria-hidden="true"]') === null;

/** Lists what a person can tap and what is smaller than a finger needs. */
export function smallTargets(container: Element): string[] {
  const all = [...container.querySelectorAll('a, button, input, [role="switch"]')];
  return all
    .filter(isForPeople)
    .map((element) => ({ element, box: element.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.width < 44 || box.height < 44))
    .map(({ element, box }) => `${element.outerHTML.slice(0, 60)} ${box.width} x ${box.height}`);
}

/**
 * Says whether an element holds something wider than itself. Below a text that ends after some lines there are
 * more of them that nobody sees, and WebKit makes the last of thousands too wide, because its sums are off by a
 * little in each.
 */
function isTooWide(element: Element): boolean {
  if (element.clientWidth === 0 || element.scrollWidth <= element.clientWidth) return false;
  if (['', 'none'].includes(getComputedStyle(element).webkitLineClamp)) return true;
  const { left, right, bottom } = element.getBoundingClientRect();
  const inside = document.createRange();
  inside.selectNodeContents(element);
  return [...inside.getClientRects()].some(
    (line) => line.top < bottom - 1 && (line.left < left - 1 || line.right > right + 1),
  );
}

/** Expects that nothing people see is wider than the place it has. */
export function expectNoOverflow(container: Element): void {
  const wide = [container, ...container.querySelectorAll('*')].filter(
    (element) => isForPeople(element) && isTooWide(element),
  );
  expect(wide.map((element) => `${element.outerHTML.slice(0, 60)} ${element.scrollWidth}`)).toEqual(
    [],
  );
}
