import type { BrowserContext, Page } from '@playwright/test';
import {
  graphemeCount,
  LIMITS,
  newEntityId,
  newShortId,
  type PhoneOp,
  type SyncReply,
} from '@pitchkin/engine';
import { HOSTILE_TEXT } from '@pitchkin/testkit';
import { test } from '../fixtures';
import { expect } from '../patient';
import { clock } from '../ports/clock';
import { rng } from '../ports/rng';
import { SCREENS } from '../screens';
import { makeWorld, NAMES, type Names } from '../world';

// Names that mean harm, as the server takes them, on the screens that show names. They have to be there letter
// by letter, and nothing else may come of them: no script, no dialog, no element, and no page that goes sideways.

test.skip(() => test.info().project.name !== 'iphone-chromium', 'one browser is enough');

/** What a text turns into, where a name of so many letters may be. */
const linesFor = (limit: number): { text: string; line: string }[] =>
  HOSTILE_TEXT.flatMap(({ text, line }) =>
    line !== null && graphemeCount(line) <= limit ? [{ text, line }] : [],
  );
/** Those of them that a chat may take for an address, because of their dot. */
const LIKE_ADDRESSES = ['Ana gpj.exe', '"},{"k":"group.delete'];
const PEOPLE = linesFor(LIMITS.seatName);
const GROUPS = linesFor(LIMITS.groupName);

/** Answers whatever the names try to call, and writes that down. */
async function listen(context: BrowserContext): Promise<string[]> {
  const heard: string[] = [];
  await context.exposeFunction('__xss', (what: string) => void heard.push(what));
  await context.addInitScript(() => {
    const { __xss: tell } = window as unknown as { __xss: (what: string) => void };
    for (const name of ['a', 'alert', 'confirm', 'prompt', 'print'])
      Object.assign(window, { [name]: () => tell(name) });
  });
  context.on('dialog', (dialog) => {
    heard.push(dialog.type());
    void dialog.dismiss();
  });
  return heard;
}

/** Counts the elements of the page by their kind, whatever their names and numbers are. */
const elementsOf = (page: Page): Promise<Record<string, number>> =>
  page.evaluate(() => {
    const counts: Record<string, number> = {};
    for (const { localName, attributes } of document.querySelectorAll('body *')) {
      // Of an attribute that a name had made the kind would be another one.
      const kind = `${localName}[${[...attributes]
        .map(({ name }) => name)
        // Words that a screen reader hears of late are hidden from it at first.
        .filter((name) => name !== 'aria-hidden')
        .sort()
        .join(' ')}]`;
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
    return counts;
  });
/** Holds the page to the width of the phone. */
const isInPlace = async (page: Page): Promise<void> => {
  const { inner, scroll } = await page.evaluate(() => ({
    ...{ inner: innerWidth, scroll: document.documentElement.scrollWidth },
  }));
  expect({ inner, scroll }).toEqual({ inner: 390, scroll: 390 });
};

/** Names that would do something in a page that takes them for markup, for code, or for its own words. */
const HOSTILE: Names = {
  robin: '<img src=x onerror=a()>',
  trip: '</script><script>alert(1)</script><b>x',
  bo: '" onfocus=a() autofocus x="',
  others: ['{{a()}}${a()}<%= a() %>', '<svg/onload=a()><a href=//x>y'],
  ...{ sam: '<b onclick=a()>&lt;s&gt;</b>', club: '<iframe srcdoc="<script>a()</script>">' },
};
/** The screens of the inventory with a name of a person or of a group. */
const WITH_NAMES = [
  ...['groups', 'offline', 'group', 'group-pending', 'group-refused', 'group-deleted'],
  ...['settings', 'share', 'join', 'join-kept', 'join-restore', 'you', 'activity'],
  ...['codes', 'you-signout-ask'],
];

/** Says whether a name stands in a text, and not as a part of a word, as in the name of a currency. */
const has = (words: string, name: string): boolean =>
  words
    .split(name)
    .some(
      (before, at, all) =>
        at < all.length - 1 && !/\w$/.test(before) && !/^\w/.test(all[at + 1] ?? ''),
    );

/** What a page shows and what is in its fields. */
const wordsOf = async (page: Page): Promise<string> => {
  const values = await page
    .locator('input')
    .evaluateAll((all) => all.map((one) => (one as HTMLInputElement).value));
  return [await page.locator('body').innerText(), ...values].join('\n');
};

for (const screen of SCREENS)
  test(`the screen ${screen.id} takes names for nothing but text`, async ({ open, nextInvite }) => {
    // It opens the screen twice, and each step may wait for twenty seconds.
    test.setTimeout(60_000);
    /** Opens it with these names, and gives how many of them it shows. */
    const look = async (
      names: Names,
    ): Promise<{ page: Page; shown: string[]; heard: string[] }> => {
      let heard: string[] = [];
      const world = makeWorld(
        async () => {
          const phone = await open();
          heard = await listen(phone.context);
          return phone;
        },
        nextInvite,
        {},
        names,
      );
      const page = await screen.open(world);
      const words = await wordsOf(page);
      const all = Object.values(names).flat();
      return { page, shown: all.map((name) => String(has(words, name))), heard };
    };
    const clean = await look(NAMES);
    // A new screen with a name has to come into the list, or nobody would look at it here.
    expect(clean.shown.includes('true')).toBe(WITH_NAMES.includes(screen.id));
    if (!clean.shown.includes('true')) return;
    const hostile = await look(HOSTILE);
    expect(hostile.shown).toEqual(clean.shown);
    expect(await elementsOf(hostile.page)).toEqual(await elementsOf(clean.page));
    await isInPlace(hostile.page);
    expect(hostile.heard).toEqual([]);
  });

test('every name that the server takes is shown letter by letter, and shared as text', async ({
  account,
  sendOps,
  open,
}) => {
  test.setTimeout(240_000);
  const ana = await account('Ana');
  const heard = await listen(ana.context);
  const base = (g: string): { id: string; g: string; at: number } => ({
    ...{ id: newEntityId(clock, rng), g, at: clock.now() },
  });
  /** Makes a group of a name with one more person of a name, and says what became of each. */
  const make = async (name: string, person: string): Promise<{ id: string; status: number[] }> => {
    const g = newEntityId(clock, rng);
    const link = newShortId(rng).padEnd(22, 'k').slice(0, 22);
    const { results } = await sendOps(ana.context, [
      {
        ...{ ...base(g), k: 'group.create', s: { name, t: 'other', cur: 'USD', simp: 0 } },
        create: { kind: 'group', seat: { id: newShortId(rng), name: 'Ana' }, link },
      },
      { ...base(g), k: 'seat.add', e: newShortId(rng), s: { name: person, st: 'active' } },
    ] satisfies PhoneOp[]);
    return { id: g, status: results.map(({ status }) => status) };
  };
  const made: { id: string; group: string; person: string }[] = [];
  for (const [n, group] of GROUPS.entries()) {
    const person = PEOPLE[n % PEOPLE.length] ?? group;
    const { id, status } = await make(group.text, person.text);
    expect(status, group.line).toEqual([200, 200]);
    made.push({ id, group: group.line, person: person.line });
  }
  expect(made.length).toBeGreaterThanOrEqual(PEOPLE.length);
  // What is too long, or has nothing to see, is no name at all.
  for (const { what, text, line } of HOSTILE_TEXT.filter(
    ({ line }) => line === null || graphemeCount(line) > LIMITS.groupName,
  ))
    expect((await make(text, 'Bo')).status[0], `${what} ${String(line === null)}`).toBe(422);

  const { page } = ana;
  await page.addInitScript(() => {
    navigator.share = (data) => {
      sessionStorage.setItem('test-shared', data?.text ?? '');
      return Promise.resolve();
    };
  });
  await page.goto('/');
  await expect(page.locator('main li')).toHaveCount(made.length, { timeout: 30_000 });
  const names = page.locator('main li .name');
  expect((await names.allInnerTexts()).sort()).toEqual(made.map(({ group }) => group).sort());
  await isInPlace(page);

  for (const { id, group, person } of made) {
    await page.goto(`/g/${id}`);
    await expect(page.locator('main h1'), group).toHaveText(group, { useInnerText: true });
    await expect(page.locator('main li')).toHaveCount(2);
    expect((await page.locator('main li .name').allInnerTexts()).sort()).toEqual(
      ['Ana', person].sort(),
    );
    await isInPlace(page);

    await page.goto(`/g/${id}/settings`);
    await expect(page.locator('main form input').first(), group).toHaveValue(group);
    await page.locator('main button[data-kind="danger"]').press('Enter');
    await expect(page.locator('dialog[open] h2'), group).toContainText(group);
    await isInPlace(page);

    await page.goto(`/g/${id}/share`);
    await expect(page.locator('main p bdi').first(), group).toHaveText(group);
    await page.getByRole('button', { name: 'Share', exact: true }).tap();
    const shared = (await page.evaluate(() => sessionStorage.getItem('test-shared'))) ?? '';
    // One line, whose only address is the link of the group, at its end.
    expect(shared, group).toMatch(new RegExp(`^Join .* on Pitchkin: \\S+/g/${id}#[\\w-]{22}$`));
    expect(shared.match(/https?:/gi), group).toHaveLength(1);
    // The name stands in it letter by letter. Only one that a chat would take for an address may stay out.
    const said = shared.slice('Join '.length, shared.indexOf(' on Pitchkin: '));
    expect(LIKE_ADDRESSES.includes(group) ? [group, 'our group'] : [group]).toContain(said);
    await isInPlace(page);

    const visitor = await open();
    const heardThere = await listen(visitor.context);
    await visitor.page.goto(shared.slice(shared.lastIndexOf('/g/')));
    await expect(visitor.page.locator('main li .name'), group).toHaveText([person], {
      useInnerText: true,
    });
    expect(await visitor.page.locator('main').innerText()).toContain(group);
    await isInPlace(visitor.page);
    await visitor.page.locator('main li button').press('Enter');
    await expect(visitor.page.locator('dialog[open] h2')).toContainText(person);
    expect(heardThere).toEqual([]);
    await visitor.context.close();
  }

  // Each change of the last while stands in Activity, with both names.
  await page.goto('/activity');
  await expect(page.locator('main li').first()).toBeVisible();
  const told = (await page.locator('main').innerText()).replace(/[\u2066-\u2069]/g, '');
  for (const { group, person } of made.slice(-5)) {
    expect(told).toContain(group);
    expect(told).toContain(person);
  }
  await isInPlace(page);
  expect(heard).toEqual([]);
});

test('a word of the owner to everybody is text as well', async ({ account }) => {
  const { page, context } = await account('Ana');
  const heard = await listen(context);
  const text = '<img src=x onerror=a()><script>alert(1)</script>';
  await context.route('**/api/sync', async (route) => {
    const answer = await route.fetch();
    const reply = (await answer.json()) as SyncReply;
    const notices = [{ id: 'n1', code: 'owner', since: clock.now(), text }];
    await route.fulfill({
      response: answer,
      json: { ...reply, config: { ...reply.config, notices } },
    });
  });
  await page.goto('/');
  await expect(page.locator('[data-banner] bdi').filter({ hasText: text })).toBeVisible();
  await isInPlace(page);
  expect(heard).toEqual([]);
});
