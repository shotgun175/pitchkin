import type { ConsoleMessage, Page } from '@playwright/test';
import { isFault, listen, TOO_LATE } from '../console';
import { expect, test } from '../fixtures';
import { axeProblems, checksIn, tabProblems, type Checks } from '../page-checks';
import { ORIGIN } from '../people';
import { hasSigninKey, isWholeWalk } from '../policy-walk';

// The sweep is only worth something when each of its checks finds what it is for and lets good pages pass.
// So here each gets small pages with one fault, in the two engines that sweep.
test.skip(
  () => !['iphone-webkit', 'android-chromium'].includes(test.info().project.name),
  'the engines of the sweep are enough',
);

type ListCheck = 'smallTargets' | 'cutControls' | 'cutTexts' | 'untranslated';

const HEAD = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width">
  <title>Pitchkin</title><style>
    body { margin: 0; font: 16px/1.5 sans-serif; }
    .control { display: block; box-sizing: border-box; width: 200px; height: 44px; margin: 8px; }
    :focus-visible { outline: 3px solid blue; outline-offset: 2px; }
  </style>`;

/** What only a screen reader has. */
const ONE_PIXEL =
  'style="position: absolute; width: 1px; height: 1px; margin: 0; overflow: hidden"';

async function show(page: Page, body: string): Promise<void> {
  await page.setContent(`${HEAD}<body>${body}`);
}

async function find(page: Page, check: ListCheck, body: string): Promise<string[]> {
  await show(page, body);
  return (await checksIn(page)).evaluate((all: Checks, name: ListCheck) => all[name](), check);
}

const pages: Record<ListCheck, { good: Record<string, string>; bad: [string, string, string][] }> =
  {
    smallTargets: {
      good: {
        'a large button': '<button class="control">Save</button>',
        'a small box in a large label':
          '<label class="control"><input type="checkbox"> Remember me</label>',
        'a link in a sentence': '<p>Read the <a href="#a">privacy page</a> first.</p>',
        'a link in a sentence, within more words':
          '<li><b>Read</b> <i>the <a href="#a">privacy page</a></i><div>Then go on</div></li>',
        'what nobody sees': '<button hidden>Save</button><input type="hidden" value="a">',
        'a large label for a box that nobody sees': `<label class="control"><input type="checkbox" ${ONE_PIXEL}> Remember me</label>`,
        'one large label of two for a file that nobody sees':
          '<label for="file">A file</label><label class="control" for="file">Pick</label><input id="file" type="file" hidden>',
        'a file that a button picks':
          '<label for="file" hidden>A file</label><input id="file" type="file" hidden><button class="control">Pick</button>',
        'a place that only tells something': '<p role="status">Saved</p>',
      },
      bad: [
        ['a button of 40 px', '<button style="width: 200px; height: 40px">Save</button>', '40.0'],
        ['a narrow one', '<button class="control" style="width: 43px">Save</button>', '43.0'],
        ['a role', '<div role="switch" tabindex="0" style="height: 20px">Dark</div>', 'Dark'],
        ['a link alone', '<p><a href="#a">Privacy</a> &middot; <a href="#b">Help</a></p>', 'Help'],
        [
          'a link under a paragraph',
          '<section><p>Some words here</p><a href="#a">Manage</a></section>',
          'Manage',
        ],
        [
          'a link under a block in a list',
          '<ul><li><div>Lakeside trip</div><a href="#a">Edit</a></li></ul>',
          'Edit',
        ],
        [
          'a link in a line of its own',
          '<p>Some words here<br><a href="#a">Manage</a></p>',
          'Manage',
        ],
        ['a small label', '<label><input type="checkbox"> Remember me</label>', 'input'],
        [
          'a small label for a box that nobody sees',
          `<label style="display: inline-block; height: 24px"><input type="checkbox" ${ONE_PIXEL}> On</label>`,
          'label "On"',
        ],
        [
          'a small label for a file that nobody sees',
          '<label style="display: inline-block; height: 24px"><input type="file" hidden>Pick a file</label>',
          'label "Pick a file"',
        ],
        [
          'a low field with a large label',
          '<label for="name" class="control">Name</label><input id="name" style="box-sizing: border-box; height: 20px">',
          '20.0',
        ],
        ['a clear box', '<input type="checkbox" style="opacity: 0">', 'input'],
      ],
    },
    cutControls: {
      good: {
        'buttons in a card': `<section style="overflow: hidden">${'<button class="control">Go</button>'.repeat(3)}</section>`,
        'a list that scrolls': `<div style="height: 90px; overflow-y: auto">${'<button class="control">Go</button>'.repeat(9)}</div>`,
        'a list that scrolls in a box that hides': `<div style="overflow: hidden; height: 90px"><div style="height: 90px; overflow-y: auto">${'<button class="control">Go</button>'.repeat(9)}</div></div>`,
        'a strip that goes sideways': `<div style="display: flex; overflow-x: auto">${'<button class="control" style="flex: none">Go</button>'.repeat(9)}</div>`,
        'a link in low lines':
          '<h1 style="line-height: 1; overflow: hidden">Going <a href="#a">home</a></h1>',
        'the box of a large label':
          '<label class="control" style="overflow: hidden"><input type="checkbox" style="position: absolute; width: 1px; height: 1px; margin: -9px; overflow: hidden"> On</label>',
        'a button that hangs out of a low box':
          '<div style="position: relative; height: 60px"><div style="overflow: hidden; height: 9px"><button class="control" style="position: absolute">Go</button></div></div>',
        'a long page': `${'<p>word</p>'.repeat(60)}<button class="control">Go</button>`,
      },
      bad: [
        [
          'a wide field in a sheet',
          '<div style="overflow: hidden auto; padding: 16px"><input aria-label="Name" style="width: 500px"></div>',
          'input "Name" is wider than its place, div',
        ],
        [
          'a cross that a field pushes out of a card',
          `<section style="overflow: hidden; margin: 8px; border: 1px solid"><div style="display: flex">
            <input style="flex: none; box-sizing: border-box; width: 390px"><button style="flex: none; width: 44px">x</button></div></section>`,
          'button "x" is wider than its place, section',
        ],
        [
          'a button that its parent cuts',
          '<div style="height: 20px; overflow: hidden"><button class="control" style="margin: 0">Save</button></div>',
          'button "Save" is higher than its place, div',
        ],
        [
          'a button beside the page',
          '<button class="control" style="margin-left: -20px">Save</button>',
          'button "Save" is wider than its place, the page',
        ],
        [
          'a button above the page',
          '<button class="control" style="margin-top: -20px">Save</button>',
          'button "Save" is higher than its place, the page',
        ],
        [
          'a button below the window that stays there',
          '<button class="control" style="position: fixed; bottom: -20px">Save</button>',
          'button "Save" is higher than its place, the page',
        ],
        [
          'a button above the window that stays there while the page scrolls',
          `<button class="control" style="position: fixed; top: -20px">Save</button>${'<p>word</p>'.repeat(60)}<script>scrollTo(0, 500)</script>`,
          'button "Save" is higher than its place, the page',
        ],
        [
          'the label of a box that nobody sees',
          `<div style="height: 20px; overflow: hidden"><label class="control"><input type="checkbox" ${ONE_PIXEL}> On</label></div>`,
          'label "On" is higher than its place, div',
        ],
        [
          'a button above the start of a list that scrolls',
          `<div style="height: 90px; overflow-y: auto"><button class="control" style="margin-top: -20px">Save</button>${'<p>word</p>'.repeat(9)}</div>`,
          'button "Save" is higher than its place, div',
        ],
        [
          'a wide row in a list that scrolls',
          `<div style="height: 90px; overflow-y: auto"><button style="width: 500px">Save</button>${'<p>word</p>'.repeat(9)}</div>`,
          'button "Save" is wider than its place, div',
        ],
      ],
    },
    cutTexts: {
      good: {
        'text that wraps': `<p style="width: 120px">${'some words '.repeat(9)}</p>`,
        'low lines': '<h1 style="line-height: 1">Going home</h1>',
        'a list that scrolls': `<div style="height: 60px; overflow-y: auto">${'<p>one</p>'.repeat(9)}</div>`,
        'a long name after two lines': `<b data-raw style="display: -webkit-box; overflow: hidden;
          -webkit-box-orient: vertical; -webkit-line-clamp: 2; width: 150px">${'Maximiliana '.repeat(6)}</b>`,
        'what only a screen reader has':
          '<p style="position: absolute; width: 1px; height: 1px; overflow: hidden">A long text</p>',
        'a mark that hangs out of a low box':
          '<div style="position: relative; height: 40px"><div style="overflow: hidden; height: 20px"><b style="position: absolute; top: 20px">New</b></div></div>',
      },
      bad: [
        [
          'a wide text',
          '<p style="width: 500px">Hello</p><p style="width: 500px; text-align: end">Hi there</p>',
          'Hi there',
        ],
        ['a word that sticks out', '<p style="width: 60px">Maximiliana</p>', 'wider'],
        [
          'a cut line',
          '<p style="width: 90px; overflow: hidden; white-space: nowrap">Hello out there</p>',
          'wider',
        ],
        [
          'an ellipsis',
          '<p style="width: 90px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis">Hello out there</p>',
          'wider',
        ],
        [
          'a second line that is cut',
          `<p style="width: 90px; height: 24px; overflow: hidden">Hello out there</p>`,
          'higher',
        ],
        [
          'a second line that lies on the next text',
          `<p style="width: 90px; height: 24px">Hello out there</p>`,
          'higher',
        ],
        [
          'a cut by something further out',
          `<div style="height: 30px; overflow: hidden"><p>One</p><p>Two</p></div>`,
          'Two',
        ],
        [
          'a message that ends after two lines',
          `<p style="display: -webkit-box; overflow: hidden;
          -webkit-box-orient: vertical; -webkit-line-clamp: 2; width: 90px">${'some words '.repeat(6)}</p>`,
          'higher',
        ],
        [
          'a name that is cut at its side and not after its lines',
          `<b data-raw style="display: -webkit-box; overflow: hidden;
          -webkit-box-orient: vertical; -webkit-line-clamp: 2; width: 60px">${'Maximiliana '.repeat(6)}</b>`,
          'wider',
        ],
        [
          'a line that something further out cuts',
          '<div style="width: 90px; overflow: hidden"><p style="width: 300px">Hello out there</p></div>',
          'wider than its place, div',
        ],
        ['half of a line', '<p style="height: 12px; overflow: hidden">Hello</p>', 'higher'],
      ],
    },
    untranslated: {
      good: {
        'a message': '<p>[H\u00e9llo~~]</p>',
        'a message with a name in it': '<p>[<bdi data-raw>Robin</bdi> p\u00e5id~~]</p>',
        'a message with a link in it':
          '<p>[R\u00e9ad <a href="#a">th\u00ee\u0161</a> n\u00f6w~~]</p>',
        'a message in a message': '<p>[Y\u00f6u: [\u00f1\u00f6]~]</p>',
        'the name of the app': '<h1>Pitchkin</h1>',
        'an amount': '<p data-raw>$12.00</p>',
        'what SvelteKit tells a screen reader': '<div id="svelte-announcer">Pitchkin home</div>',
        'signs alone': '<p>[\u00e5]</p><p>&middot;</p>',
        'a hidden text': '<p hidden>Hello</p>',
        'a field with a hint': '<input placeholder="[N\u00e5m\u00e9~]">',
      },
      bad: [
        ['a plain text', '<p>Hello</p>', '"Hello" is in no brackets'],
        ['a number', '<p>12</p>', '12'],
        ['a text after a message', '<p>[\u00d6n\u00e9~] more</p>', 'more'],
        [
          'a text between two messages',
          '<p>[\u00d6n\u00e9~]</p><b>of</b><p>[T\u0175\u00f6~]</p>',
          'of',
        ],
        ['more than the name of the app', '<p>Pitchkin helps</p>', 'helps'],
        ['half of a message', '<p>[\u00d6n\u00e9</p><p>[T\u0175\u00f6~]</p>', 'never ends'],
        ['the other half', '<p>\u00d6n\u00e9~]</p>', 'never began'],
        ['a hint in a field', '<input placeholder="Name">', 'Name'],
      ],
    },
  };

for (const [check, { good, bad }] of Object.entries(pages) as [
  ListCheck,
  (typeof pages)[ListCheck],
][])
  test(`${check} finds what it is for, and nothing else`, async ({ page }) => {
    for (const [what, body] of Object.entries(good))
      expect.soft(await find(page, check, body), what).toEqual([]);
    for (const [what, body, words] of bad)
      expect.soft((await find(page, check, body)).join('\n'), what).toContain(words);
  });

test('widths sees a page that is wider than the phone', async ({ page, viewport }) => {
  const width = viewport?.width ?? 0;
  const widths = async (body: string): Promise<{ inner: number; scroll: number }> => {
    await show(page, body);
    return (await checksIn(page)).evaluate((all) => all.widths());
  };
  expect(await widths('<p>Hello</p>')).toEqual({ inner: width, scroll: width });
  expect((await widths('<p style="width: 500px">Hello</p>')).scroll).toBeGreaterThan(width);
});

test('covered finds what the phone or a bar hides for good', async ({ page }) => {
  const covered = async (body: string): Promise<string> => {
    await show(page, body);
    const found = await (
      await checksIn(page)
    ).evaluate((all) => all.covered({ top: 59, bottom: 34 }));
    return found.join('\n');
  };
  const long = '<div>word</div>'.repeat(60);
  const bar = (height: number, below: number): string =>
    `<nav style="position: fixed; inset: auto 0 0; background: white; height: ${height}px;
      padding-bottom: ${below}px"><a href="#a">Groups</a></nav>`;
  const page100 = (padding: string, inside: string): string =>
    `<main style="padding: ${padding}">${inside}</main>`;
  const sheet = (padding: number): string =>
    `${page100('0', long)}<dialog style="margin: auto 0 0; border: 0; padding: 0 0 ${padding}px;
      max-height: 60vh; overflow: auto">${long}<button class="control">Done</button></dialog>`;
  const openSheet = async (padding: number): Promise<string> => {
    await show(page, sheet(padding));
    await page.evaluate(() => document.querySelector('dialog')?.showModal());
    const checks = await checksIn(page);
    return (await checks.evaluate((all) => all.covered({ top: 59, bottom: 34 }))).join('\n');
  };

  // A long page goes on below the home bar, and only its end has to come out from under it.
  expect(await covered(page100('59px 0 34px', long))).toBe('');
  expect(await covered(page100('50px 0 34px', long))).toBe('"word" is under the upper edge');
  expect(await covered(page100('59px 0 0', long))).toContain('"word" is under the lower edge');
  expect(await covered(page100('59px 0 94px', long) + bar(60, 34))).toBe('');
  expect(await covered(page100('59px 0 94px', long) + bar(20, 0))).toContain(
    '"Groups" is under the lower edge',
  );
  expect(await covered(page100('59px 0 34px', long) + bar(60, 34))).toContain('"word" is under');
  expect(
    await covered(page100('59px 0 34px', '<button class="control" style="margin-top: -30px">Up')),
  ).toContain('button "Up" is under the upper edge');
  // A heading that sticks to the upper edge may start anywhere, also where the home bar is.
  const sticky = (top: number): string =>
    `<div style="height: 640px"></div><h2 style="position: sticky; top: ${top}px; margin: 0">May</h2>`;
  expect(await covered(page100('59px 0 34px', sticky(59) + long))).toBe('');
  expect(await covered(page100('59px 0 34px', sticky(0) + long))).toBe(
    '"May" is under the upper edge',
  );
  expect(await openSheet(34)).toBe('');
  expect(await openSheet(0)).toContain('button "Done" is under the lower edge');
});

test('tabProblems finds what Tab misses, leads astray or does not show', async ({
  browserName,
  page,
}) => {
  // The sweep walks in Chromium only. WebKit scrolls to what has the focus a moment too late for this.
  test.skip(browserName !== 'chromium', 'only desktop-keyboard sweeps with Tab');
  const walk = async (body: string): Promise<string> => {
    await show(page, body);
    return (await tabProblems(page, await checksIn(page))).join('\n');
  };
  const button = (name: string, more = ''): string =>
    `<button class="control" ${more}>${name}</button>`;
  const radios = '<label class="control"><input type="radio" name="a"> one</label>'.repeat(3);

  expect(await walk(button('One') + radios + button('Off', 'disabled') + button('Two'))).toBe('');
  expect(await walk('<p>Nothing to reach</p>')).toBe('');
  expect(await walk(button('One') + button('Two', 'tabindex="-1"'))).toBe(
    'button "Two" is not reached by Tab',
  );
  expect(await walk('<div role="button" class="control">Div</div>')).toContain('not reached');
  expect(await walk(button('One') + button('Two', 'tabindex="1"'))).toBe(
    'button "Two" is not reached by Tab',
  );
  expect(
    await walk(
      `<div style="display: flex; flex-direction: column-reverse">${button('One')}${button('Two')}</div>`,
    ),
  ).toContain('button "Two" comes after button "One", which is below it');
  expect(await walk(button('One', 'style="outline: none"'))).toContain('does not show it');
  // An outline that is always there tells nobody where the focus is.
  expect(await walk(button('One', 'style="outline: 1px solid gray"'))).toContain(
    'does not show it',
  );
  expect(
    await walk(
      `<section style="margin: 9px; outline: 1px solid gray">${button('One', 'style="outline: none"')}</section>`,
    ),
  ).toContain('does not show it');
  expect(
    await walk(
      `<style>input { outline: none } label:focus-within { outline: 3px solid blue }</style>
        <label class="control"><input></label>`,
    ),
  ).toBe('');
  expect(
    await walk(`<div style="overflow: hidden">${button('One', 'style="margin: 0"')}</div>`),
  ).toContain('cuts off');
  expect(await walk(button('One', 'style="margin: 0"'))).toContain('leaves the window');
  const bar = '<nav style="position: fixed; inset: auto 0 0; height: 60px">Tabs</nav>';
  const tall = '<p style="height: 2000px"></p>';
  expect(await walk(`${tall}${button('Last')}${bar}`)).toContain('has the focus under nav "Tabs"');
  expect(
    await walk(
      `<style>html { scroll-padding-bottom: 80px }</style>${tall}${button('Last')}<br><br><br><br><br>${bar}`,
    ),
  ).toBe('');

  // A list that has scrolled already lies no lower for that.
  expect(
    await walk(
      `<div style="display: flex; flex-direction: column-reverse">${button('One')}
        <div style="height: 200px; overflow: auto; scroll-padding: 16px"><p style="height: 400px"></p>${button('Two')}</div></div>`,
    ),
  ).toContain('button "Two" comes after button "One", which is below it');
  const walkDialog = async (body: string): Promise<string> => {
    await show(page, body);
    await page.evaluate(() => document.querySelector('dialog')?.showModal());
    return (await tabProblems(page, await checksIn(page))).join('\n');
  };
  expect(
    await walkDialog(
      `${bar}<dialog style="margin: auto 0 0; border: 0">${button('Done')}</dialog>`,
    ),
  ).toBe('');
  // What scrolls takes along what comes before the focus.
  const many = Array.from({ length: 12 }, (_, at) => button(`Kim ${at}`)).join('');
  expect(
    await walkDialog(
      `<dialog style="height: 300px; overflow: auto; scroll-padding: 16px">${many}</dialog>`,
    ),
  ).toBe('');
  const list = (more = ''): string =>
    `<div style="height: 200px; overflow: auto; scroll-padding: 16px; ${more}">${many}</div>`;
  expect(await walk(tall + list() + button('Below') + tall + button('Last'))).toBe('');
  expect(
    await walk(
      list('display: flex; flex-flow: column-reverse').replaceAll('margin', 'flex: none; margin'),
    ),
  ).toContain('is below it');
});

test('movement finds what moves by itself and what a tap sets going', async ({ page }) => {
  const checks = async (body: string) => {
    await show(page, body);
    return checksIn(page);
  };
  const still = await checks('<button class="control">Go</button>');
  expect(await still.evaluate((all) => all.movement())).toEqual([]);
  const beat =
    '<style>@keyframes a { to { opacity: 0 } }</style><i style="animation: a 9s">Busy</i>';
  expect(await (await checks(beat)).evaluate((all) => all.movement())).toEqual(['i "Busy" moves']);

  const tapped = await checks(
    `<style>.short { animation: a 1ms } @keyframes a { to { opacity: 0 } }</style>
      <nav><a href="#a">Tab</a></nav><button class="control">Go</button><p>One</p><p>Two</p>`,
  );
  await page.evaluate(() =>
    document.querySelector('button')?.addEventListener('click', () => {
      const [one, two] = document.querySelectorAll('p');
      // The first is over before anybody can look at what runs.
      one?.classList.add('short');
      requestAnimationFrame(() => two?.animate({ opacity: 0 }, 9_000));
    }),
  );
  await (await tapped.evaluateHandle((all) => all.toTap(0))).asElement()?.tap();
  expect(await tapped.evaluate((all) => all.movement())).toEqual([
    'p "One" moves',
    'p "Two" moves',
  ]);
});

test('the tap leads to no new document', async ({ page }) => {
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `${HEAD}<body><a class="control" href="/other">Go</a>`,
    }),
  );
  await page.goto('/');
  const checks = await checksIn(page);
  await (await checks.evaluateHandle((all) => all.toTap(0))).asElement()?.tap();
  expect(await checks.evaluate((all) => all.movement())).toEqual([]);
  expect(new URL(page.url()).pathname).toBe('/');
  // What the app answers itself, as its router does, goes on.
  await page.evaluate(() =>
    document.addEventListener('click', (event) => {
      event.preventDefault();
      document.body.animate({ opacity: 0 }, 9_000);
    }),
  );
  await (await checks.evaluateHandle((all) => all.toTap(0))).asElement()?.tap();
  expect(await checks.evaluate((all) => all.movement())).toEqual(['the page moves']);
});

test('axe finds little contrast and a button without a name, but not what is allowed', async ({
  page,
}) => {
  await show(page, '<main><p>Fine</p></main>');
  expect(await axeProblems(page)).toEqual([]);
  await show(page, '<main><p style="color: #bbb">Pale</p><button class="control"></button></main>');
  expect(await axeProblems(page)).toEqual(['button-name: button', 'color-contrast: p']);
  expect(await axeProblems(page, ['button-name'])).toEqual(['color-contrast: p']);
});

test('axe also tells of a contrast that it is not sure of, but in what is listed', async ({
  page,
}) => {
  const pale = (name: string): string =>
    `<main style="background: linear-gradient(white, black)"><p class="${name}"><b>Pale</b></p></main>`;
  await show(page, pale('card'));
  expect(await axeProblems(page)).toEqual(['color-contrast, not sure (bgGradient): b']);
  expect(await axeProblems(page, ['color-contrast'])).toEqual([]);
  // Of other rules only what is wrong for certain counts.
  await show(page, '<main><input aria-label="Name" aria-describedby="nobody"></main>');
  expect(await axeProblems(page)).toEqual([]);
  await show(page, pale('tile'));
  expect(await axeProblems(page)).toEqual([]);

  // Behind the first line of the dialog lies something else than behind the second one.
  const dialog = async (more: string): Promise<string[]> => {
    await show(
      page,
      `<main><p style="position: fixed; inset: 0 0 auto; margin: 0; height: 60px">Behind</p></main>
        <dialog style="inset: 40px 0 auto; margin: 0; border: 0; padding: 0; background: white">
          <p style="margin: 0">One<br>Two<br>Three</p>${more}</dialog>`,
    );
    await page.evaluate(() => document.querySelector('dialog')?.showModal());
    return axeProblems(page);
  };
  expect(await dialog('')).toEqual([]);
  expect(await dialog(pale('card'))).toEqual(['color-contrast, not sure (bgGradient): b']);
});

test('axe leaves the page as it was, also when it fails', async ({ page }) => {
  await show(
    page,
    `<p>Behind</p><dialog style="visibility: inherit;"><button class="control">Done</button></dialog>`,
  );
  await page.evaluate(() => {
    document.body.style.visibility = 'visible';
    document.querySelector('dialog')?.showModal();
  });
  const styles = (): Promise<(string | null)[]> =>
    page.evaluate(() =>
      [document.body, document.querySelector('dialog')].map(
        (element) => element?.getAttribute('style') ?? null,
      ),
    );
  const before = await styles();
  const texts = async (): Promise<string[]> =>
    (await checksIn(page)).evaluate((all) => all.untranslated());
  const seen = await texts();
  expect(seen).toHaveLength(2);

  expect(await axeProblems(page)).toEqual([]);
  expect(await styles()).toEqual(before);
  expect(await texts()).toEqual(seen);
  // Hidden while axe looks, and there again after it failed.
  await page.evaluate(() =>
    Object.assign(window, {
      axe: {
        run: () => Promise.reject(new Error(getComputedStyle(document.body).visibility)),
      },
    }),
  );
  await expect(axeProblems(page)).rejects.toThrow('hidden');
  expect(await styles()).toEqual(before);
  expect(await texts()).toEqual(seen);
});

test('only a screen without a network may say that the API was not reached', async ({
  context,
  page,
}) => {
  const said: ConsoleMessage[] = [];
  page.on('console', (message) => said.push(message));
  await page.route(`${ORIGIN}/`, (route) => route.fulfill({ body: 'Pitchkin' }));
  await page.goto('/');
  const ask = async (path: string): Promise<ConsoleMessage | undefined> => {
    said.length = 0;
    await page.evaluate((url) => fetch(url).catch(() => null), path);
    await expect.poll(() => said.length).toBe(1);
    return said[0];
  };
  const isForgiven = (message: ConsoleMessage | undefined, isOffline: boolean): boolean =>
    message !== undefined && !isFault(message, isOffline);

  await context.setOffline(true);
  const sync = await ask('/api/sync');
  expect(isForgiven(sync, true), sync?.text()).toBe(true);
  expect(isForgiven(sync, false)).toBe(false);
  expect(isForgiven(await ask('/base.css'), true)).toBe(false);
  await context.setOffline(false);
  await page.route('**/api/sync', (route) => route.fulfill({ status: 500 }));
  expect(isForgiven(await ask('/api/sync'), true)).toBe(false);
});

test('a sync may be refused only by a page that goes away', async ({
  context,
  page,
  browserName,
}) => {
  const faults: string[] = [];
  listen(context, faults, false);
  await page.route(`${ORIGIN}/`, (route) => route.fulfill({ body: 'Pitchkin' }));
  const leaveWhile = async (path: string): Promise<string[]> => {
    faults.length = 0;
    await page.goto('/');
    // As a round that has read the phone, and comes to its request when the page is on its way out.
    await page.evaluate(
      (url) => addEventListener('pagehide', () => void fetch(url).catch(() => null)),
      path,
    );
    await page.goto('/');
    // What the page before said has come by the time that this one has said something.
    await page.evaluate(() =>
      setTimeout(() => {
        throw new Error('the last');
      }),
    );
    await expect.poll(() => faults.at(-1)).toBe('Error: the last');
    return faults.slice(0, -1);
  };
  expect(await leaveWhile('/api/sync')).toEqual([]);
  expect(await leaveWhile('/api/groups')).toHaveLength(browserName === 'webkit' ? 1 : 0);

  // The same words on a page that stays are a fault.
  faults.length = 0;
  await page.evaluate(
    (rest) => {
      const error = new Error(`${rest}/api/sync due to access control checks.`);
      error.name = 'Fetch API cannot load http';
      setTimeout(() => {
        throw error;
      });
    },
    ORIGIN.replace('http:/', ''),
  );
  await expect.poll(() => faults).toEqual([TOO_LATE]);
});

test('only the refusals of the API are no fault in the console', () => {
  const message = (
    type: 'error' | 'warning',
    text: string,
    url: string,
    isStrict = false,
    where = '',
  ): boolean =>
    isFault(
      {
        type: () => type,
        text: () => text,
        location: () => ({ url, lineNumber: 0, columnNumber: 0, line: 0, column: 0 }),
      },
      false,
      isStrict,
      where,
    );
  const refused = 'Failed to load resource: the server responded with a status of 401 (Refused)';
  expect(message('error', refused, `${ORIGIN}/api/sync`)).toBe(false);
  expect(message('warning', 'Something', `${ORIGIN}/`)).toBe(false);
  expect(message('error', refused, `${ORIGIN}/base.css`)).toBe(true);
  expect(message('error', refused, 'https://example.com/api/sync')).toBe(true);
  expect(message('error', refused.replace('401', '500'), `${ORIGIN}/api/sync`)).toBe(true);
  expect(message('error', 'A sync failed', `${ORIGIN}/api/sync`)).toBe(true);
  expect(message('error', refused.replace('401', '404'), `${ORIGIN}/api/sync`)).toBe(false);

  // Where only the start of a phone that is not signed in is expected.
  expect(message('error', refused, `${ORIGIN}/api/sync`, true)).toBe(false);
  for (const status of ['403', '404', '500'])
    expect(message('error', refused.replace('401', status), `${ORIGIN}/api/sync`, true)).toBe(true);
  const unknown = refused.replace('401', '404');
  for (const path of ['join/peek', 'invites/check']) {
    expect(message('error', unknown, `${ORIGIN}/api/${path}`, true)).toBe(false);
    expect(message('error', refused, `${ORIGIN}/api/${path}`, true)).toBe(true);
  }
  expect(message('error', unknown, `${ORIGIN}/api/join`, true)).toBe(true);
  expect(message('error', unknown, `${ORIGIN}/api/join/peek/more`, true)).toBe(true);
  expect(message('warning', 'Something', `${ORIGIN}/`, true)).toBe(true);
  const slow = `The resource ${ORIGIN}/_app/immutable/chunks/BdXlJiTi.js was preloaded using link preload but not used within a few seconds from the window's load event. Please make sure it wasn't preloaded for nothing.`;
  expect(message('warning', slow, `${ORIGIN}/`, true)).toBe(false);
  expect(message('warning', `${slow} Or else.`, `${ORIGIN}/`, true)).toBe(true);
  expect(message('warning', slow.replace('/_app/', '/ocr/'), `${ORIGIN}/`, true)).toBe(true);
  const early =
    '[JavaScript Warning: "Layout was forced before the page was fully loaded. If stylesheets are not yet loaded this may cause a flash of unstyled content." {file: "debugger eval code" line: 400}]';
  expect(message('warning', early, '', true)).toBe(false);
  expect(message('warning', early.replace('debugger eval code', `${ORIGIN}/tt.js`), '', true)).toBe(
    true,
  );

  // Only Chromium on Linux does not know this one word, and no other may be unknown to it either.
  const noWord = "Error with Permissions-Policy header: Unrecognized feature: 'bluetooth'.";
  const linux = 'chromium on linux';
  expect(message('warning', noWord, '', true, linux)).toBe(false);
  for (const where of ['', 'chromium on win32', 'chromium on darwin', 'firefox on linux'])
    expect(message('warning', noWord, '', true, where), where).toBe(true);
  for (const other of [
    noWord.replace('bluetooth', 'no-such-feature'),
    noWord.replace('Permissions', 'Document'),
    `${noWord} Or else.`,
  ])
    expect(message('warning', other, '', true, linux), other).toBe(true);
  expect(message('error', noWord, '', true, linux)).toBe(true);
});

test('the whole walk of the policy is asked for by its name, and a build says whether it has a key', () => {
  expect(['', 'chromium', 'all'].map((walk) => isWholeWalk(walk))).toEqual([false, false, true]);
  expect(() => isWholeWalk('every')).toThrow('POLICY_WALK');
  expect(hasSigninKey('env:`prod`,firebase:{key:``,identity:`a`}')).toBe(false);
  expect(hasSigninKey('env:`prod`,firebase:{key:`b`,identity:`a`}')).toBe(true);
  expect(() => hasSigninKey('env:`prod`')).toThrow('key');
});
