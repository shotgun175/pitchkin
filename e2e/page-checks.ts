import type { JSHandle, Page } from '@playwright/test';
import axe from 'axe-core';
import { UNSURE } from './a11y-exceptions';

/** What a control needs so that a finger meets it. */
const TARGET = 44;
/** The parts of the phone that cover the page: the notch and the home bar. */
export type Strips = { top: number; bottom: number };
/** What a press of Tab came to. */
export type Stop = {
  /** Its place among the controls, or -1 for something else, such as a list that scrolls. */
  at: number;
  problems: string[];
};
export type Checks = ReturnType<typeof inThePage>;

/**
 * Makes the checks that need the page itself. The whole function runs in the page, so it uses nothing from
 * outside. Each check gives what is wrong in words, and an empty list when nothing is.
 */
function inThePage(target: number) {
  const CONTROL_ROLES = [
    ...['button', 'checkbox', 'combobox', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio'],
    ...['option', 'radio', 'searchbox', 'slider', 'spinbutton', 'switch', 'tab', 'textbox'],
  ];
  /** Of these only one takes the focus by Tab; the arrows lead to the others. */
  const ROVING = '[role="tab"], [role="option"], [role="radio"], [role^="menuitem"]';
  const CONTROLS = [
    ...['a', 'button', 'input', 'select', 'textarea', 'summary'],
    ...CONTROL_ROLES.map((role) => `[role="${role}"]`),
  ].join(', ');

  /** What a tap on the label works too. In a field for text it only puts the focus. */
  const BY_LABEL = ['checkbox', 'radio', 'file', 'color']
    .map((type) => `input[type="${type}"]`)
    .join(', ');

  const styleOf = (element: Element): CSSStyleDeclaration => getComputedStyle(element);
  const hides = (overflow: string): boolean => overflow !== 'visible';
  const scrolls = (overflow: string): boolean => overflow === 'auto' || overflow === 'scroll';
  /** The element and what it stands in, up to the page itself. */
  const upFrom = (element: Element): Element[] =>
    element.parentElement === null ? [element] : [element, ...upFrom(element.parentElement)];
  /** What only a screen reader has is one pixel large. */
  const isTiny = (element: Element): boolean => {
    const { width, height } = element.getBoundingClientRect();
    return width <= 1 && height <= 1 && hides(styleOf(element).overflowX);
  };
  const isSeen = (element: Element, more: CheckVisibilityOptions = {}): boolean => {
    const { width, height } = element.getBoundingClientRect();
    return (
      element.checkVisibility({ visibilityProperty: true, ...more }) &&
      width > 0 &&
      height > 0 &&
      !upFrom(element).some(isTiny)
    );
  };
  const short = (text: string): string => {
    const line = text.replace(/\s+/g, ' ').trim();
    return line.length > 40 ? `${line.slice(0, 40)}...` : line;
  };
  const nameOf = (element: Element): string => {
    if (element.contains(document.body)) return 'the page';
    const words = element.getAttribute('aria-label') ?? element.textContent;
    return `${element.tagName.toLowerCase()} "${short(words)}"`;
  };
  /** The dialog that everything else is behind, or the page. */
  const front = (): Element =>
    [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.body;
  const controls = (within: Element = document.body): HTMLElement[] =>
    [...within.querySelectorAll<HTMLElement>(CONTROLS)].filter((element) => isSeen(element));

  /** Every text that can be seen, with the places of its lines. */
  function texts(
    within: Element = document.body,
  ): { node: Text; parent: Element; lines: DOMRect[] }[] {
    const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
    const found = [];
    while (walker.nextNode() !== null) {
      const node = walker.currentNode as Text;
      const parent = node.parentElement;
      if (parent === null || node.data.trim() === '') continue;
      if (parent.closest('script, style, noscript, template, svg title') !== null) continue;
      if (!isSeen(parent, { opacityProperty: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = [...range.getClientRects()].filter(({ width }) => width > 0);
      found.push({ node, parent, lines });
    }
    return found;
  }

  /**
   * How an element goes along when the page, or the dialog around it, scrolls: not at all when something
   * it stands in is fixed, up to the edge when that is sticky, and otherwise with everything else.
   */
  function hold(element: Element, within: Element): 'fixed' | 'sticky' | 'none' {
    const around = upFrom(element);
    const positions = around.slice(0, around.indexOf(within)).map((each) => styleOf(each).position);
    if (positions.includes('fixed')) return 'fixed';
    return positions.includes('sticky') ? 'sticky' : 'none';
  }

  /** Finds the bars that lie over the lower end of the page, such as the one of the tabs. */
  const barsBelow = (within: Element): Element[] =>
    [...within.querySelectorAll('*')].filter((element) => {
      if (styleOf(element).position !== 'fixed' || !isSeen(element)) return false;
      const { top, bottom, width } = element.getBoundingClientRect();
      return bottom >= innerHeight - 1 && top > innerHeight / 2 && width > innerWidth / 2;
    });

  /** The page does not go sideways, and no zoom made room for something wide. */
  const widths = (): { inner: number; scroll: number } => ({
    inner: innerWidth,
    scroll: document.documentElement.scrollWidth,
  });

  /** How high the window has to be so that nothing of the page, or of the dialog in front, is left to scroll. */
  function wholeHeight(): number {
    const scope = front();
    const { scrollHeight, clientHeight } =
      scope === document.body ? document.documentElement : scope;
    return innerHeight + scrollHeight - clientHeight;
  }

  const isInline = (element: Element): boolean =>
    ['inline', 'contents'].includes(styleOf(element).display);

  /**
   * A link in a sentence is as high as its line. The sentence is what stands beside the link up to the next
   * block or <br>: a paragraph above the link is none, and neither is a row of links alone.
   */
  function inSentence(element: Element): boolean {
    if (element.tagName !== 'A' || styleOf(element).display !== 'inline') return false;
    const block = upFrom(element).find((each) => !isInline(each));
    let words = '';
    let isHere = false;
    /** Goes through what stands in the block. Gives true at the end of the sentence with the link. */
    const isOver = (node: Node): boolean => {
      if (node instanceof Text && node.parentElement?.closest('a') === null) words += node.data;
      if (!(node instanceof Element)) return false;
      if (node === element) isHere = true;
      if (node.tagName !== 'BR' && isInline(node)) return [...node.childNodes].some(isOver);
      if (isHere) return true;
      words = '';
      return false;
    };
    [...(block?.childNodes ?? [])].some(isOver);
    return /[\p{L}\p{N}]/u.test(words);
  }

  /** The labels that a person can tap instead of the control. */
  const labelsOf = (element: Element): HTMLElement[] =>
    element instanceof HTMLInputElement && element.matches(BY_LABEL)
      ? [...(element.labels ?? [])].filter((label) => isSeen(label))
      : [];
  /** The labels that stand in for a control that nobody sees. */
  const labelsAlone = (): HTMLElement[][] =>
    [...document.querySelectorAll(BY_LABEL)]
      .filter((element) => !isSeen(element))
      .map(labelsOf)
      .filter((labels) => labels.length > 0);

  /** Lists the controls that a finger can miss. */
  function smallTargets(): string[] {
    const size = (element: Element): { width: number; height: number } =>
      element.getBoundingClientRect();
    const isLarge = (element: Element): boolean =>
      size(element).width > target - 0.05 && size(element).height > target - 0.05;
    return [...controls().map((element) => [element, ...labelsOf(element)]), ...labelsAlone()]
      .filter((parts) => !parts.some((part) => isLarge(part) || inSentence(part)))
      .flatMap((parts) => parts.slice(0, 1))
      .map((part) => {
        const { width, height } = size(part);
        return `${nameOf(part)} is ${width.toFixed(1)} by ${height.toFixed(1)} px`;
      });
  }

  type Holder = { around: Element; style: CSSStyleDeclaration; isPage: boolean; isFixed: boolean };
  /** The blocks that an element stands in, from the inside out: what can cut it off. */
  function holders(element: Element): Holder[] {
    const found: Holder[] = [];
    let position = 'static';
    for (const around of upFrom(element)) {
      const style = styleOf(around);
      if (isInline(around)) continue;
      const isPage = around === document.documentElement;
      // What is taken out of the page is cut only by what it is placed in.
      const escapes =
        !isPage &&
        (position === 'fixed' || (position === 'absolute' && style.position === 'static'));
      if (escapes) continue;
      found.push({ around, style, isPage, isFixed: position === 'fixed' });
      if (position === 'static' || style.position !== 'static') position = style.position;
    }
    return found;
  }

  /**
   * Lists the controls of which something cuts off a part, or that lie outside the page. A list that can be
   * scrolled to the control cuts nothing off. Only a strip goes sideways: a list that also scrolls in height
   * was not meant to.
   */
  function cutControls(): string[] {
    const problems: string[] = [];
    for (const element of [...controls(), ...labelsAlone().flat()]) {
      // The lines of a link in a sentence are held as texts.
      if (styleOf(element).display === 'inline' && element.textContent.trim() !== '') continue;
      const place = element.getBoundingClientRect();
      let [sideways, vertical] = [true, true];
      for (const { around, style, isPage, isFixed } of holders(element)) {
        if (around === element) continue;
        const say = (what: string): unknown =>
          problems.push(`${nameOf(element)} is ${what} than its place, ${nameOf(around)}`);
        const box = around.getBoundingClientRect();
        const isStrip =
          !isPage && scrolls(style.overflowX) && around.scrollHeight <= around.clientHeight + 1;
        const isList = isPage ? !isFixed : scrolls(style.overflowY);
        if (sideways && (isPage || hides(style.overflowX))) {
          const left = isPage
            ? 0
            : box.left + around.clientLeft - (isStrip ? around.scrollLeft : 0);
          const right = left + (isStrip ? around.scrollWidth : around.clientWidth);
          if (place.left < left - 1 || place.right > right + 1) say('wider');
        }
        if (vertical && (isPage || hides(style.overflowY))) {
          const start = isPage ? 0 : box.top + around.clientTop;
          const top = start - (isList ? around.scrollTop : 0);
          const bottom =
            isPage && isFixed
              ? innerHeight
              : top + around[isList ? 'scrollHeight' : 'clientHeight'];
          if (place.top < top - 1 || place.bottom > bottom + 1) say('higher');
        }
        if (isStrip) sideways = false;
        if (isList) vertical = false;
      }
    }
    return problems;
  }

  /**
   * Lists the texts of which a part is cut off, or that stick out of their block. A name that a person typed
   * may end after some lines, where its component says so with line-clamp.
   */
  function cutTexts(): string[] {
    const problems = new Set<string>();
    for (const { node, parent, lines } of texts()) {
      const say = (what: string): unknown => problems.add(`"${short(node.data)}" ${what}`);
      const isName = parent.closest('[data-raw]') !== null;
      let isBlock = true;
      let vertical = true;
      for (const { around, style, isPage } of holders(parent)) {
        const box = around.getBoundingClientRect();
        const left = isPage ? 0 : box.left + around.clientLeft;
        const right = left + around.clientWidth;
        const top = box.top + around.clientTop;
        const bottom = top + around.clientHeight;
        if (isPage || isBlock || hides(style.overflowX))
          if (lines.some((line) => line.left < left - 1 || line.right > right + 1))
            say(`is wider than its place, ${nameOf(around)}`);
        const clamped = isName && !['', 'none'].includes(style.webkitLineClamp);
        if (scrolls(style.overflowY) || clamped) vertical = false;
        if (vertical && !isPage && (isBlock || hides(style.overflowY))) {
          // The box of a line of text is higher than its letters.
          const share = hides(style.overflowY) ? 0.2 : 0.6;
          const isCut = (line: DOMRect): boolean =>
            line.top < top - share * line.height || line.bottom > bottom + share * line.height;
          if (lines.some(isCut)) say(`is higher than its place, ${nameOf(around)}`);
        }
        isBlock = false;
      }
    }
    return [...problems];
  }

  /**
   * Lists the texts that never went through the translation, in a page in the made-up language, where each
   * message stands in brackets. A message with a name in it is several texts, so the brackets are counted
   * through the whole page.
   */
  function untranslated(): string[] {
    const problems: string[] = [];
    let depth = 0;
    for (const { node, parent } of texts()) {
      if (parent.closest('[data-raw], #svelte-announcer') !== null) continue;
      let outside = '';
      for (const letter of node.data) {
        if (letter === '[') depth += 1;
        else if (letter === ']') depth -= 1;
        else if (depth === 0) outside += letter;
        if (depth < 0) {
          problems.push(`"${short(node.data)}" ends a bracket that never began`);
          depth = 0;
        }
      }
      if (/[\p{L}\p{N}]/u.test(outside.replaceAll('Pitchkin', '')))
        problems.push(`"${short(outside)}" is in no brackets`);
    }
    if (depth > 0) problems.push('a bracket never ends');
    for (const field of document.querySelectorAll('[placeholder]')) {
      const words = field.getAttribute('placeholder') ?? '';
      if (isSeen(field) && words !== '' && !/^\[[^]*\]$/.test(words))
        problems.push(`"${short(words)}" is in no brackets`);
    }
    return problems;
  }

  /**
   * Lists what lies where the phone covers the page, or a bar does, and no scrolling helps: at the upper end
   * of the page under the notch, and at the lower end under the home bar or the bar of the tabs.
   */
  function covered({ top, bottom }: Strips): string[] {
    const scope = front();
    const scroller = scope === document.body ? document.documentElement : scope;
    const things = [
      ...texts(scope).map(({ node, parent }) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const places = (): DOMRect[] => [...range.getClientRects()];
        return { name: `"${short(node.data)}"`, element: parent, places };
      }),
      ...controls(scope).map((element) => ({
        name: nameOf(element),
        element,
        places: () => [element.getBoundingClientRect()],
      })),
    ].map((thing) => ({ ...thing, held: hold(thing.element, scope) }));
    const bars = barsBelow(scope).map((bar) => bar.getBoundingClientRect().top);
    const below = Math.min(innerHeight - bottom, ...bars);
    const problems = new Set<string>();

    const before = scroller.scrollTop;
    scroller.scrollTo({ top: 0, behavior: 'instant' });
    for (const { name, places, held } of things) {
      if (places().some((place) => place.width > 0 && place.top < top - 0.5 && place.bottom > 0))
        problems.add(`${name} is under the upper edge`);
      if (held === 'fixed' && places().some((place) => place.bottom > innerHeight - bottom + 0.5))
        problems.add(`${name} is under the lower edge`);
    }
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' });
    for (const { name, places, held } of things) {
      // What sticks to the upper edge is there only now. Going out of the window it is no longer held.
      if (held === 'sticky' && places().some((place) => place.top > -1 && place.top < top - 0.5))
        problems.add(`${name} is under the upper edge`);
      if (
        held !== 'fixed' &&
        places().some((place) => place.width > 0 && place.bottom > below + 0.5)
      )
        problems.add(`${name} is under the lower edge or a bar`);
    }
    scroller.scrollTo({ top: before, behavior: 'instant' });
    return [...problems];
  }

  /** The controls that Tab has to reach, in the order of the page. */
  let wanted: HTMLElement[] = [];
  let last: { place: DOMRect; scrolled: Map<Element, number>; name: string } | null = null;
  let start: HTMLElement | null = null;
  /** The outlines that are there without the focus. */
  let atRest = new Map<Element, string>();
  const outlineOf = (element: Element): string => {
    const { outlineStyle, outlineWidth, outlineColor } = styleOf(element);
    return [outlineStyle, outlineWidth, outlineColor].join(' ');
  };

  /** Puts the focus before the first control. Gives how many there are. */
  function beforeTheFirst(): number {
    const scope = front();
    const isOneOfMany = (element: HTMLElement): boolean => {
      if (element.tabIndex < 0) return element.matches(ROVING);
      if (!(element instanceof HTMLInputElement) || element.type !== 'radio') return false;
      const same = [...scope.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter(
        ({ name, form }) => name !== '' && name === element.name && form === element.form,
      );
      return same.length > 0 && element !== (same.find(({ checked }) => checked) ?? same[0]);
    };
    const all = new Set([
      ...controls(scope),
      ...[...scope.querySelectorAll<HTMLElement>('[tabindex="0"]')].filter((each) => isSeen(each)),
    ]);
    wanted = [...all]
      .filter((element) => !element.matches(':disabled') && element.closest('[inert]') === null)
      .filter((element) => !isOneOfMany(element))
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    last = null;
    start = document.createElement('span');
    start.tabIndex = -1;
    start.style.position = 'absolute';
    scope.prepend(start);
    start.focus();
    atRest = new Map([...scope.querySelectorAll('*')].map((each) => [each, outlineOf(each)]));
    return wanted.length;
  }

  /** The focus can be seen, all around, and nothing lies over it. */
  function ringProblems(element: HTMLElement): string[] {
    // A field may show the focus on the box around it.
    const ring = upFrom(element)
      .slice(0, 4)
      .find((each) => {
        const { outlineStyle, outlineWidth, outlineColor } = styleOf(each);
        const isClear = /^(?:transparent|rgba\(.*, 0\)|.*\/ 0\))$/.test(outlineColor);
        const isThere = outlineStyle !== 'none' && Number.parseFloat(outlineWidth) >= 1 && !isClear;
        return isThere && outlineOf(each) !== atRest.get(each);
      });
    if (ring === undefined) return ['has the focus and does not show it'];
    const { outlineOffset, outlineWidth } = styleOf(ring);
    const out = Number.parseFloat(outlineOffset) + Number.parseFloat(outlineWidth);
    const box = ring.getBoundingClientRect();
    const [left, right] = [box.left - out, box.right + out];
    const [top, bottom] = [box.top - out, box.bottom + out];
    const problems: string[] = [];
    if (left < -1 || right > innerWidth + 1 || top < -1 || bottom > innerHeight + 1)
      problems.push('has an outline that leaves the window');
    for (const around of upFrom(ring).slice(1, -1)) {
      const { overflowX, overflowY } = styleOf(around);
      if (!hides(overflowX) && !hides(overflowY)) continue;
      const place = around.getBoundingClientRect();
      if (
        left < place.left - 1 ||
        right > place.right + 1 ||
        top < place.top - 1 ||
        bottom > place.bottom + 1
      )
        problems.push(`has an outline that ${nameOf(around)} cuts off`);
    }
    // A bar behind an open dialog covers nothing of it.
    for (const over of front().querySelectorAll('*')) {
      if (!['fixed', 'sticky'].includes(styleOf(over).position) || !isSeen(over)) continue;
      if (over.contains(ring) || ring.contains(over)) continue;
      const place = over.getBoundingClientRect();
      if (
        left < place.right - 1 &&
        right > place.left + 1 &&
        top < place.bottom - 1 &&
        bottom > place.top + 1
      )
        problems.push(`has the focus under ${nameOf(over)}`);
    }
    return problems;
  }

  /** Looks at what has the focus now. Gives null at the end of the page. */
  function stop(): Stop | null {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement) || element === document.body || element === start)
      return null;
    const problems = ringProblems(element);
    const place = element.getBoundingClientRect();
    // What stays in its place has none in the order of the page.
    if (hold(element, front()) === 'none') {
      const scrolled = new Map(upFrom(element).map((each) => [each, each.scrollTop]));
      // What holds both may have scrolled since the last one. A list with only one of them moves nothing else.
      const up = [...scrolled].reduce(
        (sum, [each, top]) => sum + top - (last?.scrolled.get(each) ?? top),
        0,
      );
      const isBack =
        last !== null &&
        place.bottom + up <= last.place.top + 1 &&
        place.left < last.place.right - 1;
      if (isBack) problems.push(`comes after ${last?.name ?? ''}, which is below it`);
      last = { place, scrolled, name: nameOf(element) };
    }
    return {
      at: wanted.indexOf(element),
      problems: problems.map((problem) => `${nameOf(element)} ${problem}`),
    };
  }

  /** Takes the start away again and names the controls that Tab did not reach. */
  function neverReached(reached: readonly number[]): string[] {
    start?.remove();
    return wanted.filter((_, at) => !reached.includes(at)).map(nameOf);
  }

  /** What moved since the checks began, though a person asked for less of that. */
  const moved = new Set<string>();
  for (const kind of ['animationstart', 'transitionrun'])
    document.addEventListener(
      kind,
      ({ target: element }) => moved.add(element instanceof Element ? nameOf(element) : kind),
      true,
    );
  async function movement(): Promise<string[]> {
    // An animation that a tap leads to begins with one of the next pictures of the page.
    for (let frame = 0; frame < 3; frame += 1)
      await new Promise((resolve) => requestAnimationFrame(resolve));
    for (const { effect } of document.getAnimations())
      if (effect instanceof KeyframeEffect && effect.target !== null)
        moved.add(nameOf(effect.target));
    return [...moved].map((name) => `${name} moves`);
  }

  /**
   * Finds the first link or button, or the second, which a tap changes no setting with. The tabs come last.
   * From now on no link leads anywhere: a new page would take the checks away. It is held back before the
   * router of the app hears of the tap, which lets such a tap be.
   */
  function toTap(at: number): HTMLElement | null {
    addEventListener(
      'click',
      (event) => {
        if (event.target instanceof Element && event.target.closest('a') !== null)
          event.preventDefault();
      },
      true,
    );
    const all = controls(front()).filter(
      (element) => element.matches('a, button') && !element.matches(':disabled, [role="switch"]'),
    );
    const tabs = all.filter((element) => element.closest('nav') !== null);
    return [...all.filter((element) => !tabs.includes(element)), ...tabs][at] ?? null;
  }

  return {
    ...{ widths, wholeHeight, smallTargets, cutControls, cutTexts, untranslated, covered },
    ...{ beforeTheFirst, stop, neverReached, movement, toTap, nameOf },
  };
}

/** Puts the checks into a page. They are gone when it loads anew. */
export const checksIn = (page: Page): Promise<JSHandle<Checks>> =>
  page.evaluateHandle(inThePage, TARGET);

/** Goes through a page with Tab, and gives what is wrong with the way or with what shows the focus. */
export async function tabProblems(page: Page, checks: JSHandle<Checks>): Promise<string[]> {
  const count = await checks.evaluate((all) => all.beforeTheFirst());
  const reached: number[] = [];
  const problems: string[] = [];
  // Some stops are no control, such as a list that scrolls, so there may be more of them.
  for (let press = 0; press < 2 * count + 5; press += 1) {
    await page.keyboard.press('Tab');
    const stop = await checks.evaluate((all) => all.stop());
    if (stop === null || reached.includes(stop.at)) break;
    problems.push(...stop.problems);
    if (stop.at >= 0) reached.push(stop.at);
  }
  const missed = await checks.evaluate((all, seen) => all.neverReached(seen), reached);
  return [...problems, ...missed.map((name) => `${name} is not reached by Tab`)];
}

/** The rules of WCAG 2.2 at the levels A and AA that a program can check. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * Looks with axe for what makes a page hard to use, such as text with too little contrast. A contrast that axe
 * is not sure of counts too, but in the elements of UNSURE. The page behind an open dialog is hidden meanwhile:
 * nobody can use it, and axe is unsure of every text with something else behind its second line.
 *
 * @param page The page.
 * @param allowed The ids of the rules that this page need not keep.
 * @returns The rule and the element of each finding.
 */
export async function axeProblems(page: Page, allowed: readonly string[] = []): Promise<string[]> {
  type Window = { axe?: typeof axe };
  if (!(await page.evaluate(() => (window as Window).axe !== undefined)))
    await page.evaluate(axe.source);
  const found = await page.evaluate(
    async ({ values, unsure }) => {
      const dialog = [...document.querySelectorAll<HTMLElement>('dialog:modal')].at(-1);
      const parts = dialog === undefined ? [] : [document.body, dialog];
      const before = parts.map(({ style }) => style.visibility);
      parts.forEach(({ style }, at) => (style.visibility = at === 0 ? 'hidden' : 'visible'));
      const { violations, incomplete } = await (window as unknown as Required<Window>).axe
        .run(document, {
          runOnly: { type: 'tag', values },
          resultTypes: ['violations', 'incomplete'],
          elementRef: true,
        })
        .finally(() => {
          parts.forEach(({ style }, at) => (style.visibility = before[at] ?? ''));
        });
      const list = (results: axe.Result[], more: string) =>
        results.flatMap(({ id, nodes }) =>
          nodes.map(({ target, element, any }) => {
            const why =
              more && ` (${String((any[0]?.data as { messageKey?: string } | null)?.messageKey)})`;
            return { id, element, words: `${id}${more}${why}: ${target.flat().join(' ')}` };
          }),
        );
      const doubts = list(incomplete, ', not sure').filter(
        ({ id, element }) =>
          id === 'color-contrast' && !unsure.some((selector) => element?.closest(selector)),
      );
      return [...list(violations, ''), ...doubts].map(({ id, words }) => ({ id, words }));
    },
    { values: TAGS, unsure: UNSURE.map(({ selector }) => selector) },
  );
  return found.filter(({ id }) => !allowed.includes(id)).map(({ words }) => words);
}
